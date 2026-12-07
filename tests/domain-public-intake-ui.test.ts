import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  type CustomerPortalChatRoomOption,
  type CustomerPortalEventSettings,
  type CustomerPortalProfile,
  type CustomerPortalTypedIntakeLinkSummary,
} from '../src/lib/customer-portal.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
  type CustomerPortalIntakeChildExpiryMode,
} from '../src/lib/customer-portal-intake-model.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

let server: ViteDevServer;
let managerMod: typeof import('../src/components/CustomerPortalIntakeManager.tsx');
let pageMod: typeof import('../src/components/CustomerPortalLinksPage.tsx');

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  managerMod = (await server.ssrLoadModule('/src/components/CustomerPortalIntakeManager.tsx')) as
    typeof import('../src/components/CustomerPortalIntakeManager.tsx');
  pageMod = (await server.ssrLoadModule('/src/components/CustomerPortalLinksPage.tsx')) as
    typeof import('../src/components/CustomerPortalLinksPage.tsx');
});

after(() => server.close());

const ROOM_MAIN: CustomerPortalChatRoomOption = {
  id: '00000000-0000-4000-8000-000000000010',
  kind: 'main',
  label: '主聊天室',
  defaultLabel: '主聊天室',
  customName: null,
  eventDay: null,
  venueId: null,
};

const ROOM_DAY: CustomerPortalChatRoomOption = {
  id: '00000000-0000-4000-8000-000000000011',
  kind: 'day',
  label: 'Day 1',
  defaultLabel: 'Day 1',
  customName: null,
  eventDay: '2026-12-30',
  venueId: null,
};

const BASE_EVENT_SETTINGS: CustomerPortalEventSettings = {
  configured: true,
  revision: 3,
  defaultAccessMode: 'editable',
  defaultExpiryDays: 14,
  allowRealtimeImport: true,
  cutoffLocked: false,
  showProductQuickPresets: true,
  fieldPolicy: {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedPriorities: ['must', 'high', 'normal'],
  },
  notice: {
    enabled: true,
    title: '活动填写说明',
    body: '请在截单前核对数量。',
    images: ['notice/1.png'],
    version: 2,
  },
  defaultChatPermissions: [{ roomId: ROOM_MAIN.id, permission: 'read' }],
  intakeDefaults: {
    maxClaims: 30,
    maxVisits: 300,
    verificationMode: 'passcode',
    verificationQuestion: '',
    passcode: 'M3-2026',
    answers: [],
  },
  sourceProfileId: null,
  sourceProfileName: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
};

function sampleProfile(overrides: Partial<CustomerPortalProfile> = {}): CustomerPortalProfile {
  return {
    profileId: '00000000-0000-4000-8000-000000000099',
    name: '亲友团模板',
    description: '',
    isDefault: false,
    revision: 1,
    accessMode: 'read_only',
    defaultExpiryDays: 7,
    allowRealtimeImport: false,
    cutoffLocked: true,
    showProductQuickPresets: true,
    fieldPolicy: {
      ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      allowAdd: false,
      note: 'required',
    },
    notice: {
      enabled: true,
      title: '亲友团须知',
      body: '截止周日晚八点',
      images: ['notice/profile.png'],
      version: 1,
    },
    defaultChatPermissions: [
      { roomId: ROOM_MAIN.id, permission: 'write' },
      { roomId: '00000000-0000-4000-8000-000000000999', permission: 'read' },
    ],
    intakeDefaults: {
      maxClaims: 50,
      maxVisits: 0,
      verificationMode: 'qa',
      verificationQuestion: '暗号是什么？',
      passcode: '',
      answers: ['ソクバイ', 'sokubuy'],
    },
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function sampleIntakeLink(
  overrides: Partial<CustomerPortalTypedIntakeLinkSummary> = {},
): CustomerPortalTypedIntakeLinkSummary {
  return {
    intakeId: '00000000-0000-4000-8000-000000000055',
    label: 'Twitter 公开招单',
    status: 'active',
    token: 'a'.repeat(64),
    tokenHint: 'aaaa',
    expiresAt: '2026-12-25T15:00:00.000Z',
    revokedAt: null,
    maxClaims: 40,
    claimCount: 12,
    maxVisits: 200,
    visitCount: 55,
    activeSpawnedCount: 12,
    spawnedWithRecordedCount: 2,
    verificationMode: 'qa',
    verificationQuestion: '群主昵称？',
    passcode: '',
    answers: ['小王'],
    accessMode: 'editable',
    childExpiryMode: 'until_event_end',
    childExpiryDays: null,
    allowRealtimeImportOverride: false,
    cutoffLocked: true,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    fieldPolicyOverride: {
      ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      allowRemove: false,
    },
    effectiveFieldPolicy: {
      ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      allowRemove: false,
    },
    noticeOverride: {
      enabled: true,
      title: '母链接定制告知',
      body: '先到先得',
      images: ['notice/custom.png'],
      version: 1,
    },
    effectiveNotice: {
      title: '母链接定制告知',
      body: '先到先得',
      images: ['notice/custom.png'],
      version: 1,
      contentHash: 'hash',
    },
    chatPermissionsOverride: true,
    chatPermissions: [{ roomId: ROOM_DAY.id, permission: 'write' }],
    effectiveChatPermissions: [{ roomId: ROOM_DAY.id, permission: 'write' }],
    lastClaimedAt: null,
    lastVisitedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    revision: 4,
    ...overrides,
  };
}

test('summarizeIntakeChildExpiry formats legacy and v0.5.0 child expiry modes clearly', () => {
  const { summarizeIntakeChildExpiry } = managerMod;
  assert.equal(summarizeIntakeChildExpiry('inherit', null), '子链接：跟随母链接');
  assert.equal(summarizeIntakeChildExpiry('until_event_end', null), '子链接：直到活动结束');
  assert.equal(summarizeIntakeChildExpiry('days', 15), '子链接：15 天');
  assert.equal(summarizeIntakeChildExpiry('days', null), '子链接：30 天');
  assert.equal(summarizeIntakeChildExpiry('never', null), '子链接：长期有效');

  // v0.5.0 follow_mother offsets & mother long-term degradation
  assert.equal(summarizeIntakeChildExpiry('follow_mother', null, null, 0, null, '2026-12-31T14:59:00.000Z'), '子链接：跟随母链接');
  assert.equal(summarizeIntakeChildExpiry('follow_mother', null, null, -3, null, '2026-12-31T14:59:00.000Z'), '子链接：母链接前 3 天');
  assert.equal(summarizeIntakeChildExpiry('follow_mother', null, null, 7, null, '2026-12-31T14:59:00.000Z'), '子链接：母链接后 7 天');
  assert.equal(summarizeIntakeChildExpiry('follow_mother', null, null, 7, null, null), '子链接：长期有效（母链接长期有效）');

  // v0.5.0 custom days / exact datetime / long-term
  assert.equal(summarizeIntakeChildExpiry('custom', 14, null, 0, null), '子链接：领取后 14 天');
  assert.equal(summarizeIntakeChildExpiry('custom', null, null, 0, null), '子链接：长期有效');
  assert.match(
    summarizeIntakeChildExpiry('custom', null, null, 0, '2026-12-31T14:59:00.000Z'),
    /^子链接：至 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/,
  );
});

test('describeUntilEventEndHint returns precise info/warn guidance for future, past, and unset eventEndsAt', () => {
  const { describeUntilEventEndHint } = managerMod;
  const now = Date.parse('2026-12-15T00:00:00.000Z');

  const future = describeUntilEventEndHint('2026-12-31T14:59:00.000Z', now);
  assert.equal(future.tone, 'info');
  assert.match(future.text, /将与本活动结束时间同步（2026\/12\/31 23:59 JST）/);

  const past = describeUntilEventEndHint('2026-12-01T00:00:00.000Z', now);
  assert.equal(past.tone, 'warn');
  assert.match(past.text, /已过/);
  assert.match(past.text, /JST/);

  for (const unset of [null, undefined, '', 'not-a-date']) {
    const res = describeUntilEventEndHint(unset, now);
    assert.equal(res.tone, 'info');
    assert.match(res.text, /当前活动尚未设定举办日或结束时间/);
  }
});

test('parseIntakeChildExpiryDays validates strict integer 1..365 range', () => {
  const { parseIntakeChildExpiryDays } = pageMod;
  assert.equal(parseIntakeChildExpiryDays('1'), 1);
  assert.equal(parseIntakeChildExpiryDays(' 30 '), 30);
  assert.equal(parseIntakeChildExpiryDays('365'), 365);
  for (const bad of ['', ' ', '0', '-1', '366', '1.5', '1e2', '30天', '9999999999']) {
    assert.equal(parseIntakeChildExpiryDays(bad), 'invalid', bad);
  }
});

test('initialIntakeFormRules initializes create defaults and restores all override groups and v0.5.0 fields in edit mode', () => {
  const { initialIntakeFormRules, isIntakeFormPureInherit } = pageMod;
  const ctx = { eventSettings: BASE_EVENT_SETTINGS, chatRooms: [ROOM_MAIN, ROOM_DAY] };

  const created = initialIntakeFormRules(ctx);
  assert.equal(created.label, '');
  assert.equal(created.expiresAtIso, null);
  assert.equal(created.accessMode, 'editable');
  assert.deepEqual(created.childExpiry, { mode: 'follow_mother', offsetDays: 0 });
  assert.equal(created.showTeamName, false);
  assert.equal(created.showEventName, true);
  assert.equal(created.realtime, null);
  assert.equal(created.cutoff, false);
  assert.equal(created.policyMode, 'inherit');
  assert.equal(created.noticeMode, 'inherit');
  assert.equal(created.chatMode, 'inherit');
  assert.deepEqual(created.intakeDefaults, BASE_EVENT_SETTINGS.intakeDefaults);
  assert.equal(isIntakeFormPureInherit(created, BASE_EVENT_SETTINGS), true);

  // Changing childExpiry, display toggles, or intakeDefaults breaks pure inherit
  assert.equal(
    isIntakeFormPureInherit({ ...created, childExpiry: { mode: 'follow_mother', offsetDays: -2 } }, BASE_EVENT_SETTINGS),
    false,
  );
  assert.equal(
    isIntakeFormPureInherit({ ...created, childExpiry: { mode: 'custom', days: 7, exactAt: null } }, BASE_EVENT_SETTINGS),
    false,
  );
  assert.equal(
    isIntakeFormPureInherit({ ...created, showTeamName: true }, BASE_EVENT_SETTINGS),
    false,
  );
  assert.equal(
    isIntakeFormPureInherit({ ...created, showEventName: false }, BASE_EVENT_SETTINGS),
    false,
  );
  assert.equal(
    isIntakeFormPureInherit(
      { ...created, intakeDefaults: { ...created.intakeDefaults, maxClaims: 99 } },
      BASE_EVENT_SETTINGS,
    ),
    false,
  );

  // Unconfigured event defaults accessMode to editable for public intake
  const unconfigured = initialIntakeFormRules({
    eventSettings: { ...BASE_EVENT_SETTINGS, configured: false, defaultAccessMode: 'read_only' },
    chatRooms: [ROOM_MAIN],
  });
  assert.equal(unconfigured.accessMode, 'editable');

  // Create mode with future eventEndsAt auto-fills expiresAtIso while keeping default follow_mother offset 0
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const futureEndIso = '2026-12-31T14:59:00.000Z';
  const createdWithEventEnd = initialIntakeFormRules(
    { ...ctx, eventEndsAt: futureEndIso },
    undefined,
    now,
  );
  assert.equal(createdWithEventEnd.expiresAtIso, futureEndIso);
  assert.deepEqual(createdWithEventEnd.childExpiry, { mode: 'follow_mother', offsetDays: 0 });
  assert.equal(isIntakeFormPureInherit(createdWithEventEnd, BASE_EVENT_SETTINGS), true);

  // Past or unset eventEndsAt leaves expiresAtIso null
  const createdPastEventEnd = initialIntakeFormRules(
    { ...ctx, eventEndsAt: '2026-12-01T00:00:00.000Z' },
    undefined,
    now,
  );
  assert.equal(createdPastEventEnd.expiresAtIso, null);
  assert.deepEqual(createdPastEventEnd.childExpiry, { mode: 'follow_mother', offsetDays: 0 });

  // Edit mode restores overrides + v0.5.0 child expiry & display toggles; null editing.expiresAt stays null
  const link = sampleIntakeLink({
    childExpiryMode: 'follow_mother',
    childExpiryOffsetDays: -3,
    showTeamName: true,
    showEventName: false,
  });
  const edited = initialIntakeFormRules({ ...ctx, eventEndsAt: futureEndIso }, link, now);
  assert.equal(edited.label, 'Twitter 公开招单');
  assert.equal(edited.expiresAtIso, '2026-12-25T15:00:00.000Z');
  assert.deepEqual(edited.childExpiry, { mode: 'follow_mother', offsetDays: -3 });
  assert.equal(edited.showTeamName, true);
  assert.equal(edited.showEventName, false);
  assert.equal(edited.realtime, false);
  assert.equal(edited.cutoff, true);
  assert.equal(edited.policyMode, 'custom');
  assert.equal(edited.policy.allowRemove, false);
  assert.equal(edited.noticeMode, 'custom');
  assert.equal(edited.notice.title, '母链接定制告知');
  assert.equal(edited.chatMode, 'custom');
  assert.deepEqual(edited.grants, [{ roomId: ROOM_DAY.id, permission: 'write' }]);
  assert.equal(isIntakeFormPureInherit(edited, BASE_EVENT_SETTINGS), false);

  const editedUnlimitedExpiry = initialIntakeFormRules(
    { ...ctx, eventEndsAt: futureEndIso },
    sampleIntakeLink({ expiresAt: null }),
    now,
  );
  assert.equal(editedUnlimitedExpiry.expiresAtIso, null);

  // Edit mode with null noticeOverride falls back to eventSettings.notice (preserving enabled: true)
  const editedInheritNotice = initialIntakeFormRules(
    ctx,
    sampleIntakeLink({ noticeOverride: null }),
  );
  assert.equal(editedInheritNotice.noticeMode, 'inherit');
  assert.equal(editedInheritNotice.notice.enabled, true);
  assert.equal(editedInheritNotice.notice.title, '活动填写说明');
});

test('applyProfileToIntakeFormRules maps legacy & v0.5.0 profiles, preserves label, snaps cross-event expired dates, and strips cross-event images', () => {
  const { initialIntakeFormRules, applyProfileToIntakeFormRules } = pageMod;
  const ctx = { eventSettings: BASE_EVENT_SETTINGS, chatRooms: [ROOM_MAIN, ROOM_DAY] };
  const base = {
    ...initialIntakeFormRules(ctx),
    label: '保留原名',
    expiresAtIso: '2026-12-20T18:00:00.000Z',
  };

  // Legacy profile (no expiryMode / intakeChildExpiryMode)
  const withDays = applyProfileToIntakeFormRules(base, sampleProfile({ defaultExpiryDays: 7 }), [ROOM_MAIN, ROOM_DAY]);
  assert.equal(withDays.label, '保留原名');
  assert.equal(withDays.expiresAtIso, '2026-12-20T18:00:00.000Z');
  assert.equal(withDays.accessMode, 'read_only');
  assert.deepEqual(withDays.childExpiry, { mode: 'custom', days: 7, exactAt: null });
  assert.equal(withDays.realtime, false);
  assert.equal(withDays.cutoff, true);
  assert.equal(withDays.policyMode, 'custom');
  assert.equal(withDays.policy.allowAdd, false);
  assert.equal(withDays.noticeMode, 'custom');
  assert.deepEqual(withDays.notice.images, ['notice/profile.png']);
  assert.equal(withDays.chatMode, 'custom');
  // Unknown room filtered out by activeGrants
  assert.deepEqual(withDays.grants, [{ roomId: ROOM_MAIN.id, permission: 'write' }]);
  assert.equal(withDays.intakeDefaults.verificationMode, 'qa');
  assert.deepEqual(withDays.intakeDefaults.answers, ['ソクバイ', 'sokubuy']);

  const withNever = applyProfileToIntakeFormRules(base, sampleProfile({ defaultExpiryDays: null }), [ROOM_MAIN, ROOM_DAY]);
  assert.deepEqual(withNever.childExpiry, { mode: 'custom', days: 0, exactAt: null });

  // v0.5.0 cross-event public_intake profile: snaps expired exact_datetime to new eventEndsAt, preserves label, strips images, restores display toggles
  let adaptedCount = 0;
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const crossEventProfile = sampleProfile({
    sourceEventId: '00000000-0000-4000-8000-0000000000aa',
    sourceEventName: '上一场活动',
    scopeKind: 'public_intake',
    expiryMode: 'exact_datetime',
    expiryExactAt: '2026-11-01T10:00:00.000Z',
    intakeChildExpiryMode: 'follow_mother',
    intakeChildExpiryOffsetDays: 5,
    intakeShowTeamName: true,
    intakeShowEventName: false,
  });
  const appliedCross = applyProfileToIntakeFormRules(base, crossEventProfile, [ROOM_MAIN, ROOM_DAY], {
    currentEventId: '00000000-0000-4000-8000-0000000000bb',
    eventEndsAt: '2026-12-31T14:59:00.000Z',
    nowMs: now,
    onAdapted: adapted => {
      if (adapted) adaptedCount += 1;
    },
  });
  assert.equal(appliedCross.label, '保留原名');
  assert.equal(appliedCross.expiresAtIso, '2026-12-31T14:59:00.000Z');
  assert.equal(adaptedCount, 1);
  assert.deepEqual(appliedCross.childExpiry, { mode: 'follow_mother', offsetDays: 5 });
  assert.equal(appliedCross.showTeamName, true);
  assert.equal(appliedCross.showEventName, false);
  assert.deepEqual(appliedCross.notice.images, []);
});

test('buildIntakeSubmitPayload validates inputs and assembles v0.5.0 and legacy payloads accurately', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = pageMod;
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const fullCtx = {
    eventSettings: BASE_EVENT_SETTINGS,
    chatRooms: [ROOM_MAIN, ROOM_DAY],
    supportsStage8fControls: true,
    supportsPriorityControls: true,
    supportsPortalV050Controls: true,
  };
  const base = initialIntakeFormRules(fullCtx);

  // 1. Validation failures
  const tooLongLabel = buildIntakeSubmitPayload({ ...base, label: 'a'.repeat(121) }, fullCtx, now);
  assert.equal(tooLongLabel.ok, false);

  const badPasscode = buildIntakeSubmitPayload(
    { ...base, intakeDefaults: { ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS, verificationMode: 'passcode', passcode: '   ' } },
    fullCtx,
    now,
  );
  assert.equal(badPasscode.ok, false);

  const pastExpiry = buildIntakeSubmitPayload({ ...base, expiresAtIso: '2026-12-01T00:00:00.000Z' }, fullCtx, now);
  assert.equal(pastExpiry.ok, false);

  const pastChildExact = buildIntakeSubmitPayload(
    { ...base, childExpiry: { mode: 'custom', days: 0, exactAt: '2026-12-01T00:00:00.000Z' } },
    fullCtx,
    now,
  );
  assert.equal(pastChildExact.ok, false);

  const badNotice = buildIntakeSubmitPayload(
    { ...base, noticeMode: 'custom', notice: { enabled: true, title: '  ', body: 'hi', images: [] } },
    fullCtx,
    now,
  );
  assert.equal(badNotice.ok, false);

  // 2. Valid follow_mother with offset + display toggles + pure inherit overrides
  const followRes = buildIntakeSubmitPayload(
    {
      ...base,
      label: ' 公开招单 ',
      expiresAtIso: '2026-12-30T14:59:00.000Z',
      childExpiry: { mode: 'follow_mother', offsetDays: -2 },
      showTeamName: true,
      showEventName: false,
    },
    fullCtx,
    now,
  );
  assert.equal(followRes.ok, true);
  if (followRes.ok) {
    assert.equal(followRes.payload.label, '公开招单');
    assert.equal(followRes.payload.expiresAt, '2026-12-30T14:59:00.000Z');
    assert.equal(followRes.payload.childExpiryMode, 'follow_mother');
    assert.equal(followRes.payload.childExpiryOffsetDays, -2);
    assert.equal(followRes.payload.childExpiryDays, null);
    assert.equal(followRes.payload.childExpiryExactAt, null);
    assert.equal(followRes.payload.showTeamName, true);
    assert.equal(followRes.payload.showEventName, false);
    assert.equal(followRes.payload.fieldPolicyOverride, null);
    assert.equal(followRes.payload.noticeOverride, null);
    assert.equal(followRes.payload.allowRealtimeImportOverride, null);
    assert.equal(followRes.payload.cutoffLocked, false);
    assert.equal(followRes.payload.chatPermissionsOverride, false);
    assert.deepEqual(followRes.payload.chatPermissions, []);
  }

  // 3. Valid custom overrides + custom days mode
  const customRes = buildIntakeSubmitPayload(
    {
      ...base,
      childExpiry: { mode: 'custom', days: 21, exactAt: null },
      realtime: false,
      cutoff: true,
      policyMode: 'custom',
      policy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowAdd: false, allowedPriorities: ['high', 'normal'] },
      noticeMode: 'custom',
      notice: { enabled: true, title: ' 标题 ', body: ' 正文 ', images: ['a.png'] },
      chatMode: 'custom',
      grants: [
        { roomId: ROOM_DAY.id, permission: 'write' },
        { roomId: '00000000-0000-4000-8000-000000000999', permission: 'read' },
      ],
    },
    fullCtx,
    now,
  );
  assert.equal(customRes.ok, true);
  if (customRes.ok) {
    assert.equal(customRes.payload.childExpiryMode, 'custom');
    assert.equal(customRes.payload.childExpiryDays, 21);
    assert.equal(customRes.payload.childExpiryOffsetDays, 0);
    assert.equal(customRes.payload.childExpiryExactAt, null);
    assert.equal(customRes.payload.allowRealtimeImportOverride, false);
    assert.equal(customRes.payload.cutoffLocked, true);
    assert.deepEqual(customRes.payload.fieldPolicyOverride?.allowedPriorities, ['high', 'normal']);
    assert.deepEqual(customRes.payload.noticeOverride, {
      enabled: true,
      title: '标题',
      body: '正文',
      images: ['a.png'],
    });
    assert.equal(customRes.payload.chatPermissionsOverride, true);
    assert.deepEqual(customRes.payload.chatPermissions, [{ roomId: ROOM_DAY.id, permission: 'write' }]);
  }

  // 4. Legacy flags strip unsupported fields & map childExpiry back to legacy modes
  const legacyRes = buildIntakeSubmitPayload(
    {
      ...base,
      childExpiry: { mode: 'custom', days: 14, exactAt: null },
      realtime: false,
      cutoff: true,
      policyMode: 'custom',
      policy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedPriorities: ['must', 'normal'] },
      chatMode: 'custom',
      grants: [{ roomId: ROOM_MAIN.id, permission: 'write' }],
    },
    {
      chatRooms: [ROOM_MAIN],
      supportsStage8fControls: false,
      supportsPriorityControls: false,
      supportsPortalV050Controls: false,
    },
    now,
  );
  assert.equal(legacyRes.ok, true);
  if (legacyRes.ok) {
    assert.equal(legacyRes.payload.childExpiryMode, 'days');
    assert.equal(legacyRes.payload.childExpiryDays, 14);
    assert.equal('childExpiryOffsetDays' in legacyRes.payload, false);
    assert.equal('showTeamName' in legacyRes.payload, false);
    assert.equal(legacyRes.payload.allowRealtimeImportOverride, null);
    assert.equal(legacyRes.payload.cutoffLocked, false);
    assert.equal(legacyRes.payload.chatPermissionsOverride, false);
    assert.deepEqual(legacyRes.payload.chatPermissions, []);
    assert.equal('allowedPriorities' in (legacyRes.payload.fieldPolicyOverride ?? {}), false);
  }
});

test('legacy until_event_end intake links and profiles keep until_event_end until the child expiry tabs are changed', () => {
  const { initialIntakeFormRules, applyProfileToIntakeFormRules, buildIntakeSubmitPayload, isIntakeFormPureInherit } = pageMod;
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const ctx = { eventSettings: BASE_EVENT_SETTINGS, chatRooms: [ROOM_MAIN, ROOM_DAY] };
  const v050Ctx = { ...ctx, supportsStage8fControls: true, supportsPriorityControls: true, supportsPortalV050Controls: true };
  const legacyCtx = { ...ctx, supportsStage8fControls: true, supportsPriorityControls: true, supportsPortalV050Controls: false };

  const created = initialIntakeFormRules(ctx);
  assert.equal(created.preservedChildExpiryMode, null);
  assert.equal(
    isIntakeFormPureInherit({ ...created, preservedChildExpiryMode: 'until_event_end' }, BASE_EVENT_SETTINGS),
    false,
  );

  const edited = initialIntakeFormRules(ctx, sampleIntakeLink({ childExpiryMode: 'until_event_end' }), now);
  assert.equal(edited.preservedChildExpiryMode, 'until_event_end');
  assert.equal(
    initialIntakeFormRules(ctx, sampleIntakeLink({ childExpiryMode: 'follow_mother' }), now).preservedChildExpiryMode,
    null,
  );

  // Rename / edit without touching the tabs keeps the legacy mode on v0.5.0 and pre-migration databases.
  const renamed = buildIntakeSubmitPayload({ ...edited, label: '改名后的母链接' }, v050Ctx, now);
  assert.equal(renamed.ok, true);
  if (renamed.ok) {
    assert.equal(renamed.payload.label, '改名后的母链接');
    assert.equal(renamed.payload.childExpiryMode, 'until_event_end');
    assert.equal(renamed.payload.childExpiryOffsetDays, 0);
    assert.equal(renamed.payload.childExpiryDays, null);
    assert.equal(renamed.payload.childExpiryExactAt, null);
  }
  const renamedLegacy = buildIntakeSubmitPayload(edited, legacyCtx, now);
  assert.equal(renamedLegacy.ok, true);
  if (renamedLegacy.ok) {
    assert.equal(renamedLegacy.payload.childExpiryMode, 'until_event_end');
    assert.equal(renamedLegacy.payload.childExpiryDays, null);
    assert.equal('childExpiryOffsetDays' in renamedLegacy.payload, false);
    assert.equal('childExpiryExactAt' in renamedLegacy.payload, false);
  }

  // Interacting with ChildLinkExpiryTabs clears the preserved legacy mode.
  const switched = buildIntakeSubmitPayload(
    { ...edited, childExpiry: { mode: 'custom', days: 10, exactAt: null }, preservedChildExpiryMode: null },
    v050Ctx,
    now,
  );
  assert.equal(switched.ok, true);
  if (switched.ok) {
    assert.equal(switched.payload.childExpiryMode, 'custom');
    assert.equal(switched.payload.childExpiryDays, 10);
  }

  // Applying a profile with until_event_end preserves it; a later v0.5.0 profile clears it again.
  const fromLegacyProfile = applyProfileToIntakeFormRules(
    created,
    sampleProfile({ intakeChildExpiryMode: 'until_event_end' }),
    [ROOM_MAIN, ROOM_DAY],
  );
  assert.equal(fromLegacyProfile.preservedChildExpiryMode, 'until_event_end');
  const fromFollowProfile = applyProfileToIntakeFormRules(
    fromLegacyProfile,
    sampleProfile({ intakeChildExpiryMode: 'follow_mother', intakeChildExpiryOffsetDays: 0 }),
    [ROOM_MAIN, ROOM_DAY],
  );
  assert.equal(fromFollowProfile.preservedChildExpiryMode, null);
});

test('buildIntakeSubmitPayload rejects follow_mother offsets that already lie in the past', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = pageMod;
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const ctx = {
    eventSettings: BASE_EVENT_SETTINGS,
    chatRooms: [ROOM_MAIN],
    supportsStage8fControls: true,
    supportsPriorityControls: true,
    supportsPortalV050Controls: true,
  };
  const base = { ...initialIntakeFormRules(ctx), expiresAtIso: '2026-12-11T00:00:00.000Z' };

  const pastOffset = buildIntakeSubmitPayload(
    { ...base, childExpiry: { mode: 'follow_mother', offsetDays: -2 } },
    ctx,
    now,
  );
  assert.deepEqual(pastOffset, {
    ok: false,
    error: '派生子链接偏移后的到期时间已早于当前时间，请调小提前天数或延后母链接停止领取时间。',
  });

  const futureOffset = buildIntakeSubmitPayload(
    { ...base, childExpiry: { mode: 'follow_mother', offsetDays: 3 } },
    ctx,
    now,
  );
  assert.equal(futureOffset.ok, true);

  // A long-term mother link has no anchor to offset from, so any offset is accepted.
  const longTermMother = buildIntakeSubmitPayload(
    { ...base, expiresAtIso: null, childExpiry: { mode: 'follow_mother', offsetDays: -5 } },
    ctx,
    now,
  );
  assert.equal(longTermMother.ok, true);
});

test('buildIntakeSubmitPayload rejects non-default v0.5.0 intake options on pre-migration databases', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = pageMod;
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const ctx = {
    eventSettings: BASE_EVENT_SETTINGS,
    chatRooms: [ROOM_MAIN],
    supportsStage8fControls: false,
    supportsPriorityControls: false,
    supportsPortalV050Controls: false,
  };
  const base = { ...initialIntakeFormRules(ctx), expiresAtIso: '2026-12-30T00:00:00.000Z' };

  const offset = buildIntakeSubmitPayload({ ...base, childExpiry: { mode: 'follow_mother', offsetDays: 3 } }, ctx, now);
  assert.deepEqual(offset, {
    ok: false,
    error: '当前数据库尚未升级至 v0.5.0，暂不支持子链接前后天数偏移，请将偏移调回 0 天。',
  });

  // Exact datetime is rejected instead of being silently downgraded to `never`.
  const exactAt = buildIntakeSubmitPayload(
    { ...base, childExpiry: { mode: 'custom', days: 0, exactAt: '2026-12-20T00:00:00.000Z' } },
    ctx,
    now,
  );
  assert.deepEqual(exactAt, {
    ok: false,
    error: '当前数据库尚未升级至 v0.5.0，暂不支持为派生子链接指定具体日期时间，请改用天数或长期有效。',
  });

  const displayError = '当前数据库尚未升级至 v0.5.0，暂不支持修改公开招单页名称显隐开关，请保持默认设置。';
  assert.deepEqual(buildIntakeSubmitPayload({ ...base, showTeamName: true }, ctx, now), { ok: false, error: displayError });
  assert.deepEqual(buildIntakeSubmitPayload({ ...base, showEventName: false }, ctx, now), { ok: false, error: displayError });

  const defaults = buildIntakeSubmitPayload(base, ctx, now);
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.equal(defaults.payload.childExpiryMode, 'inherit');
    assert.equal(defaults.payload.childExpiryDays, null);
    assert.equal('showTeamName' in defaults.payload, false);
    assert.equal('showEventName' in defaults.payload, false);
  }

  const longTerm = buildIntakeSubmitPayload({ ...base, childExpiry: { mode: 'custom', days: 0, exactAt: null } }, ctx, now);
  assert.equal(longTerm.ok, true);
  if (longTerm.ok) assert.equal(longTerm.payload.childExpiryMode, 'never');
});

test('IntakeDefaultsEditor renders +10人 stepper, chevron-collapsed visit limit with placeholder, 3 verification tabs, and manager cards show child expiry without legacy checkboxes', () => {
  const { IntakeDefaultsEditor, CustomerPortalIntakeManager } = managerMod;

  const editorHtml = renderToStaticMarkup(
    createElement(IntakeDefaultsEditor, {
      value: DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
      onChange() {},
    }),
  );
  assert.match(editorHtml, /\+10人/);
  assert.match(editorHtml, /展开访问人数上限/);
  assert.equal(editorHtml.includes('高级设置：访问人数上限'), false);
  assert.equal(editorHtml.includes('portal-intake-preset-chip'), false);
  assert.equal(editorHtml.includes('value="0"'), false);
  assert.match(editorHtml, /无需验证/);
  assert.match(editorHtml, /口令（Passcode）/);
  assert.match(editorHtml, /安全问答/);
  assert.equal(editorHtml.includes('高级设置：安全问答认证'), false);
  assert.equal(editorHtml.includes('portal-intake-checkbox'), false);

  // When maxVisits > 0, the visit-limit input renders expanded with exact guidance placeholder
  const editorWithVisitsHtml = renderToStaticMarkup(
    createElement(IntakeDefaultsEditor, {
      value: { ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS, maxClaims: 20, maxVisits: 300 },
      onChange() {},
    }),
  );
  assert.match(editorWithVisitsHtml, />访问人数上限<\/label>/);
  assert.match(editorWithVisitsHtml, /建议按预期客户数的 3–5 倍设置（如 300 次），0 表示不设上限。/);
  assert.match(editorWithVisitsHtml, /value="300"/);
  assert.match(editorWithVisitsHtml, /value="20"/);

  const managerHtml = renderToStaticMarkup(
    createElement(CustomerPortalIntakeManager, {
      scope: {
        client: {} as TaskManagementScope['client'],
        teamId: '00000000-0000-4000-8000-000000000001',
        eventId: '00000000-0000-4000-8000-000000000002',
        userId: '00000000-0000-4000-8000-000000000003',
      },
      eventPriorityMode: 'five_tier',
      eventStatus: 'prepared',
      eventEndsAt: '2026-12-31T14:59:00.000Z',
      chatRooms: [ROOM_MAIN, ROOM_DAY],
      intakeLinks: [sampleIntakeLink({ token: null })],
      onCreateIntake() {},
      onEditIntake() {},
      onChanged() {},
    }),
  );
  assert.match(managerHtml, /子链接：直到活动结束/);
  assert.match(managerHtml, /自定义告知/);
  assert.match(managerHtml, /子链接默认截单/);
  assert.equal(managerHtml.includes('portal-intake-checkbox'), false);
});

test('resolveIntakeCardStatus distinguishes event-end cutoff from active and revoked states', () => {
  const { isIntakeStoppedByEventEnd, resolveIntakeCardStatus } = managerMod;
  const now = Date.parse('2026-12-31T15:00:00.000Z');
  const pastEnd = '2026-12-31T08:00:00.000Z';
  const futureEnd = '2027-01-02T08:00:00.000Z';

  // Active until_event_end past scheduled end -> closed to new claims (muted, not revoked)
  assert.equal(isIntakeStoppedByEventEnd({ status: 'active', childExpiryMode: 'until_event_end' }, pastEnd, now), true);
  const stopped = resolveIntakeCardStatus({ status: 'active', childExpiryMode: 'until_event_end' }, pastEnd, now);
  assert.equal(stopped.eventEnded, true);
  assert.equal(stopped.tone, 'muted');
  assert.match(stopped.label, /停止新领/);

  // Before scheduled end -> still active
  assert.equal(isIntakeStoppedByEventEnd({ status: 'active', childExpiryMode: 'until_event_end' }, futureEnd, now), false);
  assert.equal(resolveIntakeCardStatus({ status: 'active', childExpiryMode: 'until_event_end' }, futureEnd, now).label, '招单进行中');

  // Undated or other expiry modes -> unaffected by eventEndsAt
  assert.equal(isIntakeStoppedByEventEnd({ status: 'active', childExpiryMode: 'until_event_end' }, null, now), false);
  assert.equal(isIntakeStoppedByEventEnd({ status: 'active', childExpiryMode: 'never' }, pastEnd, now), false);
  assert.equal(isIntakeStoppedByEventEnd({ status: 'revoked', childExpiryMode: 'until_event_end' }, pastEnd, now), false);
  assert.equal(resolveIntakeCardStatus({ status: 'revoked', childExpiryMode: 'until_event_end' }, pastEnd, now).tone, 'danger');
});
