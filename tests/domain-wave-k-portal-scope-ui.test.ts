import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  computeIntakeScopeSummary,
  filterProfileScopeForEvent,
  hasActiveIntakeScope,
  normalizeScopeValues,
  sameScopeValues,
} from '../src/components/customer-portal-links/intake-scope.ts';
import type { AddDemandFormProps, PortalActions } from '../src/components/customer-portal/portal-model.ts';
import {
  detectPortalAiScopeMismatch,
  formatPortalScopeSummaryText,
  hasPortalScopeRestriction,
  resolvePortalScopeAutoSelect,
} from '../src/components/customer-portal/portal-scope.ts';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../src/i18n/index.ts';
import { portalEn, portalJa, portalLockReasonText, portalZh } from '../src/i18n/portal.ts';
import { tasksEn, tasksJa, tasksZh } from '../src/i18n/tasks.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  type CustomerPortalCatalog,
  type CustomerPortalEventSettings,
  type CustomerPortalInfo,
  type CustomerPortalLockReason,
  type CustomerPortalProfile,
  type CustomerPortalTask,
  type CustomerPortalTypedIntakeLinkSummary,
} from '../src/lib/customer-portal.ts';
import { DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS } from '../src/lib/customer-portal-intake-model.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

type RulesModule = typeof import('../src/components/customer-portal-links/intake-rules.ts');
type ManagerModule = typeof import('../src/components/CustomerPortalIntakeManager.tsx');
type HubModule = typeof import('../src/components/customer-portal-links/PortalIntakeHubCard.tsx');
type AddFormModule = typeof import('../src/components/customer-portal/AddDemandForm.tsx');
type TaskDetailsModule = typeof import('../src/components/customer-portal/PortalTaskDetails.tsx');
type DictionaryModule = typeof import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');

// `intake-rules.ts` imports `.tsx` modules, so it goes through Vite like the components.
// The booth dictionary keeps module-level caches, so it must be the same instance the form uses.
let server: ViteDevServer;
let rulesMod: RulesModule;
let managerMod: ManagerModule;
let hubMod: HubModule;
let addFormMod: AddFormModule;
let taskDetailsMod: TaskDetailsModule;
let dictionaryMod: DictionaryModule;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  rulesMod = (await server.ssrLoadModule('/src/components/customer-portal-links/intake-rules.ts')) as RulesModule;
  managerMod = (await server.ssrLoadModule('/src/components/CustomerPortalIntakeManager.tsx')) as ManagerModule;
  hubMod = (await server.ssrLoadModule('/src/components/customer-portal-links/PortalIntakeHubCard.tsx')) as HubModule;
  addFormMod = (await server.ssrLoadModule('/src/components/customer-portal/AddDemandForm.tsx')) as AddFormModule;
  taskDetailsMod = (await server.ssrLoadModule('/src/components/customer-portal/PortalTaskDetails.tsx')) as TaskDetailsModule;
  dictionaryMod = (await server.ssrLoadModule('/src/lib/customer-portal/portal-booth-dictionary-cache.ts')) as DictionaryModule;
});

after(async () => { await server.close(); });

/* --------------------------------------------------------------------------
   Fixtures. The scope fields are declared here so the file type-checks both
   before and after the `src/lib/customer-portal*` contract types are merged.
   -------------------------------------------------------------------------- */

type ScopeFields = { allowedEventDays?: string[] | null; allowedHallIds?: string[] | null };
type ProfileScopeFields = { intakeAllowedEventDays?: string[] | null; intakeAllowedHallIds?: string[] | null };
type IntakeLink = CustomerPortalTypedIntakeLinkSummary & ScopeFields;
type EventHall = { id: string; name: string; venueId: string; venueName: string; sortOrder: number; mappedDays: string[] };

const NOW = Date.parse('2026-12-10T00:00:00.000Z');
const DAY1 = '2026-12-30';
const DAY2 = '2026-12-31';
const DAY3 = '2027-01-01';
const OLD_DAY1 = '2026-08-15';
const OLD_DAY2 = '2026-08-16';
const EVENT_DAYS = [DAY1, DAY2, DAY3];
const VENUE_ID = '00000000-0000-4000-8000-0000000000d1';
const VENUE = '東京ビッグサイト';

const EAST_ID = '00000000-0000-4000-8000-0000000000e1';
const WEST_ID = '00000000-0000-4000-8000-0000000000e2';
const SOUTH_ID = '00000000-0000-4000-8000-0000000000e3';
const UNKNOWN_HALL_ID = '00000000-0000-4000-8000-0000000000ef';

// EAST lists DAY1 twice on purpose: a repeated day is still one map.
const EAST: EventHall = { id: EAST_ID, name: '東1ホール', venueId: VENUE_ID, venueName: VENUE, sortOrder: 1, mappedDays: [DAY1, DAY2, DAY1] };
const WEST: EventHall = { id: WEST_ID, name: '西1ホール', venueId: VENUE_ID, venueName: VENUE, sortOrder: 2, mappedDays: [DAY2] };
const SOUTH: EventHall = { id: SOUTH_ID, name: '南1ホール', venueId: VENUE_ID, venueName: VENUE, sortOrder: 3, mappedDays: [DAY3] };
const EVENT_HALLS = [EAST, WEST, SOUTH];

const SCOPE: TaskManagementScope = {
  client: {} as TaskManagementScope['client'],
  teamId: '00000000-0000-4000-8000-000000000001',
  eventId: '00000000-0000-4000-8000-000000000002',
  userId: '00000000-0000-4000-8000-000000000003',
};
const OTHER_EVENT_ID = '00000000-0000-4000-8000-0000000000ff';

const EVENT_SETTINGS: CustomerPortalEventSettings = {
  configured: true,
  revision: 1,
  defaultAccessMode: 'editable',
  defaultExpiryDays: 14,
  allowRealtimeImport: true,
  cutoffLocked: false,
  showProductQuickPresets: true,
  fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
  notice: { enabled: false, title: '', body: '', images: [], version: 1 },
  defaultChatPermissions: [],
  intakeDefaults: { ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS, answers: [] },
  sourceProfileId: null,
  sourceProfileName: null,
  updatedAt: null,
};

const FORM_CONTEXT = { eventSettings: EVENT_SETTINGS, chatRooms: [] };
const SUBMIT_CONTEXT = {
  chatRooms: [],
  supportsStage8fControls: true,
  supportsPriorityControls: true,
  supportsPortalV050Controls: true,
};
const SCOPED_SUBMIT_CONTEXT = {
  ...SUBMIT_CONTEXT,
  supportsIntakeScope: true,
  eventDays: EVENT_DAYS,
  eventHalls: EVENT_HALLS,
};

function makeLink(overrides: Partial<CustomerPortalTypedIntakeLinkSummary> & ScopeFields = {}): IntakeLink {
  return {
    intakeId: '00000000-0000-4000-8000-000000000301',
    label: '冬季公开招单',
    status: 'active',
    token: null,
    tokenHint: 'abcd',
    expiresAt: null,
    revokedAt: null,
    maxClaims: 0,
    claimCount: 3,
    maxVisits: 0,
    visitCount: 5,
    activeSpawnedCount: 3,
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
    effectiveFieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    noticeOverride: null,
    effectiveNotice: null,
    chatPermissionsOverride: false,
    chatPermissions: [],
    effectiveChatPermissions: [],
    lastClaimedAt: null,
    lastVisitedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    revision: 1,
    allowedEventDays: null,
    allowedHallIds: null,
    ...overrides,
  };
}

function makeProfile(
  overrides: Partial<CustomerPortalProfile> & ProfileScopeFields = {},
): CustomerPortalProfile & ProfileScopeFields {
  return {
    profileId: '00000000-0000-4000-8000-000000000101',
    sourceEventId: OTHER_EVENT_ID,
    sourceEventName: '上一场活动',
    scopeKind: 'public_intake',
    name: '招单模板',
    description: '',
    isDefault: false,
    accessMode: 'editable',
    defaultExpiryDays: null,
    expiryMode: 'never',
    expiryExactAt: null,
    intakeChildExpiryMode: 'follow_mother',
    intakeChildExpiryOffsetDays: 0,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: true,
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    notice: { enabled: false, title: '', body: '', images: [], version: 1 },
    revision: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    intakeAllowedEventDays: null,
    intakeAllowedHallIds: null,
    ...overrides,
  };
}

type SubmitResult = ReturnType<RulesModule['buildIntakeSubmitPayload']>;

function expectPayload(result: SubmitResult) {
  assert.ok(result.ok, result.ok ? undefined : result.error);
  return result.payload as typeof result.payload & ScopeFields;
}

function summarize(scopeRestricted: boolean, allowedEventDays: string[], allowedHallIds: string[]) {
  return computeIntakeScopeSummary({
    scopeRestricted, allowedEventDays, allowedHallIds, eventDays: EVENT_DAYS, eventHalls: EVENT_HALLS,
  });
}

/* --------------------------------------------------------------------------
   1. Scope normalization and the day × hall map count
   -------------------------------------------------------------------------- */

test('normalizeScopeValues trims, drops blanks, removes duplicates, and sorts by code point without mutating input', () => {
  const input = [' b ', 'a', '', '   ', 'B', 'a', 'b'];
  assert.deepEqual(normalizeScopeValues(input), ['B', 'a', 'b']);
  assert.deepEqual(input, [' b ', 'a', '', '   ', 'B', 'a', 'b']);
  assert.deepEqual(normalizeScopeValues([DAY3, DAY1, ` ${DAY2}`, DAY1]), [DAY1, DAY2, DAY3]);
  for (const empty of [null, undefined, [], ['', '  ']]) assert.deepEqual(normalizeScopeValues(empty), []);
});

test('sameScopeValues treats null, undefined, and empty lists as unrestricted and ignores order and duplicates', () => {
  for (const left of [null, undefined, [], [' ']]) {
    for (const right of [null, undefined, [], [' ']]) assert.equal(sameScopeValues(left, right), true);
    assert.equal(sameScopeValues(left, [DAY1]), false);
    assert.equal(sameScopeValues([DAY1], left), false);
  }
  assert.equal(sameScopeValues([DAY2, DAY1, DAY2], [` ${DAY1}`, DAY2]), true);
  assert.equal(sameScopeValues([DAY1, DAY2], [DAY1]), false);
  assert.equal(sameScopeValues([DAY1, DAY2], [DAY1, DAY3]), false);
});

test('computeIntakeScopeSummary counts every mapped (hall, day) pair when the scope is unrestricted', () => {
  assert.deepEqual(summarize(false, [], []), {
    restricted: false,
    selectedDays: [],
    selectedHallIds: [],
    isInvalidEmpty: false,
    effectiveDayCount: 3,
    effectiveHallCount: 3,
    availableMapCount: 4,
  });

  const singleDay = computeIntakeScopeSummary({
    scopeRestricted: false, allowedEventDays: [], allowedHallIds: [], eventDays: [DAY2], eventHalls: [WEST],
  });
  assert.equal(singleDay.effectiveDayCount, 1);
  assert.equal(singleDay.effectiveHallCount, 1);
  assert.equal(singleDay.availableMapCount, 1);

  const nothingConfigured = computeIntakeScopeSummary({
    scopeRestricted: false, allowedEventDays: [], allowedHallIds: [], eventDays: [], eventHalls: [],
  });
  assert.equal(nothingConfigured.availableMapCount, 0);
  assert.equal(nothingConfigured.isInvalidEmpty, false);
});

test('computeIntakeScopeSummary limits maps to the selected days when only days are restricted', () => {
  const day1 = summarize(true, [DAY1], []);
  assert.equal(day1.availableMapCount, 1);
  assert.equal(day1.effectiveDayCount, 1);
  assert.equal(day1.effectiveHallCount, 3, 'an empty hall selection leaves every hall open');
  assert.equal(day1.isInvalidEmpty, false);

  assert.equal(summarize(true, [DAY2], []).availableMapCount, 2);
  const twoDays = summarize(true, [DAY3, DAY2, DAY3], []);
  assert.deepEqual(twoDays.selectedDays, [DAY2, DAY3]);
  assert.equal(twoDays.effectiveDayCount, 2);
  assert.equal(twoDays.availableMapCount, 3);
});

test('computeIntakeScopeSummary limits maps to the selected halls when only halls are restricted', () => {
  const east = summarize(true, [], [EAST_ID]);
  assert.equal(east.availableMapCount, 2, 'a repeated mapped day counts once');
  assert.equal(east.effectiveDayCount, 3, 'an empty day selection leaves every day open');
  assert.equal(east.effectiveHallCount, 1);
  assert.equal(east.isInvalidEmpty, false);

  const eastAndSouth = summarize(true, [], [SOUTH_ID, EAST_ID, EAST_ID]);
  assert.deepEqual(eastAndSouth.selectedHallIds, [EAST_ID, SOUTH_ID]);
  assert.equal(eastAndSouth.effectiveHallCount, 2);
  assert.equal(eastAndSouth.availableMapCount, 3);
});

test('computeIntakeScopeSummary counts the exact day × hall intersection and de-duplicates mapped days', () => {
  assert.equal(summarize(true, [DAY1], [EAST_ID]).availableMapCount, 1, 'DAY1 is listed twice on EAST');
  assert.equal(summarize(true, [DAY1, DAY2], [EAST_ID]).availableMapCount, 2);
  assert.equal(summarize(true, [DAY1, DAY2], [EAST_ID, WEST_ID]).availableMapCount, 3);

  const partial = summarize(true, [DAY2, DAY3], [WEST_ID, SOUTH_ID]);
  assert.equal(partial.availableMapCount, 2, 'two of the four selected pairs have a map');
  assert.equal(partial.effectiveDayCount, 2);
  assert.equal(partial.effectiveHallCount, 2);
});

test('computeIntakeScopeSummary separates a zero-map selection from an invalid empty restriction', () => {
  const zeroMaps = summarize(true, [DAY1], [WEST_ID]);
  assert.equal(zeroMaps.availableMapCount, 0);
  assert.equal(zeroMaps.isInvalidEmpty, false);

  assert.equal(summarize(true, [], []).isInvalidEmpty, true);
  assert.equal(summarize(true, [' '], ['']).isInvalidEmpty, true);
  assert.equal(summarize(false, [], []).isInvalidEmpty, false);
});

/* --------------------------------------------------------------------------
   2. Form initialization, pure inherit, and submit validation
   -------------------------------------------------------------------------- */

test('initialIntakeFormRules starts unrestricted and restores a normalized scope when editing', () => {
  const { initialIntakeFormRules } = rulesMod;
  const scopeOf = (link?: IntakeLink) => {
    const { scopeRestricted, allowedEventDays, allowedHallIds } = initialIntakeFormRules(FORM_CONTEXT, link, NOW);
    return { scopeRestricted, allowedEventDays, allowedHallIds };
  };
  const unrestricted = { scopeRestricted: false, allowedEventDays: [], allowedHallIds: [] };

  assert.deepEqual(scopeOf(), unrestricted);
  assert.deepEqual(scopeOf(makeLink()), unrestricted);
  assert.deepEqual(scopeOf(makeLink({ allowedEventDays: undefined, allowedHallIds: undefined })), unrestricted);

  assert.deepEqual(scopeOf(makeLink({ allowedEventDays: [DAY2, ` ${DAY1}`, DAY2] })), {
    scopeRestricted: true, allowedEventDays: [DAY1, DAY2], allowedHallIds: [],
  });
  assert.deepEqual(scopeOf(makeLink({ allowedHallIds: [WEST_ID, EAST_ID, WEST_ID] })), {
    scopeRestricted: true, allowedEventDays: [], allowedHallIds: [EAST_ID, WEST_ID],
  });
  assert.deepEqual(scopeOf(makeLink({ allowedEventDays: [DAY3], allowedHallIds: [SOUTH_ID] })), {
    scopeRestricted: true, allowedEventDays: [DAY3], allowedHallIds: [SOUTH_ID],
  });
});

test('isIntakeFormPureInherit turns false as soon as the scope restriction is switched on', () => {
  const { initialIntakeFormRules, isIntakeFormPureInherit } = rulesMod;
  const created = initialIntakeFormRules(FORM_CONTEXT, undefined, NOW);
  assert.equal(isIntakeFormPureInherit(created, EVENT_SETTINGS), true);
  assert.equal(isIntakeFormPureInherit({ ...created, scopeRestricted: true }, EVENT_SETTINGS), false);
});

test('buildIntakeSubmitPayload rejects an empty restriction with a localized error', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = rulesMod;
  const rules = { ...initialIntakeFormRules(FORM_CONTEXT, undefined, NOW), scopeRestricted: true };
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(
      buildIntakeSubmitPayload(rules, SCOPED_SUBMIT_CONTEXT, NOW, locale),
      { ok: false, error: TASKS[locale].cpinScopeEmptyError },
      locale,
    );
  }
  // Days and halls that no longer exist in the event do not count as a selection,
  // and a previously restricted dimension must never silently broaden to null ("all").
  assert.equal(
    buildIntakeSubmitPayload({ ...rules, allowedEventDays: [OLD_DAY1] }, SCOPED_SUBMIT_CONTEXT, NOW).ok,
    false,
  );
  assert.equal(
    buildIntakeSubmitPayload({ ...rules, allowedEventDays: [DAY1], allowedHallIds: [UNKNOWN_HALL_ID] }, SCOPED_SUBMIT_CONTEXT, NOW).ok,
    false,
  );
  assert.equal(
    buildIntakeSubmitPayload({ ...rules, allowedEventDays: [OLD_DAY1], allowedHallIds: [EAST_ID] }, SCOPED_SUBMIT_CONTEXT, NOW).ok,
    false,
  );
});

test('buildIntakeSubmitPayload refuses to drop a restriction silently when the database does not support it', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = rulesMod;
  const rules = {
    ...initialIntakeFormRules(FORM_CONTEXT, undefined, NOW),
    scopeRestricted: true, allowedEventDays: [DAY1], allowedHallIds: [EAST_ID],
  };
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(
      buildIntakeSubmitPayload(rules, { ...SCOPED_SUBMIT_CONTEXT, supportsIntakeScope: false }, NOW, locale),
      { ok: false, error: TASKS[locale].cpinDbNoScopeError },
      locale,
    );
  }
});

test('buildIntakeSubmitPayload outputs sorted unique days and halls, with null for an open dimension', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = rulesMod;
  const base = { ...initialIntakeFormRules(FORM_CONTEXT, undefined, NOW), scopeRestricted: true };
  const submit = (allowedEventDays: string[], allowedHallIds: string[], context = SCOPED_SUBMIT_CONTEXT) => {
    const payload = expectPayload(buildIntakeSubmitPayload({ ...base, allowedEventDays, allowedHallIds }, context, NOW));
    return { days: payload.allowedEventDays, halls: payload.allowedHallIds };
  };

  assert.deepEqual(submit([DAY2, DAY1, DAY2], [WEST_ID, EAST_ID, WEST_ID]), {
    days: [DAY1, DAY2], halls: [EAST_ID, WEST_ID],
  });
  assert.deepEqual(submit([DAY2], []), { days: [DAY2], halls: null });
  assert.deepEqual(submit([], [SOUTH_ID]), { days: null, halls: [SOUTH_ID] });
  assert.deepEqual(submit([OLD_DAY1, DAY1], [UNKNOWN_HALL_ID, EAST_ID]), { days: [DAY1], halls: [EAST_ID] });
  // Event lists that have not loaded yet must not wipe the selection.
  assert.deepEqual(
    submit([DAY1], [EAST_ID], { ...SCOPED_SUBMIT_CONTEXT, eventDays: [], eventHalls: [] }),
    { days: [DAY1], halls: [EAST_ID] },
  );
});

test('buildIntakeSubmitPayload clears a saved scope with explicit nulls only when the database supports it', () => {
  const { initialIntakeFormRules, buildIntakeSubmitPayload } = rulesMod;
  const edited = initialIntakeFormRules(
    FORM_CONTEXT, makeLink({ allowedEventDays: [DAY1], allowedHallIds: [EAST_ID] }), NOW,
  );
  const cleared = { ...edited, scopeRestricted: false };

  const supported = expectPayload(buildIntakeSubmitPayload(cleared, SCOPED_SUBMIT_CONTEXT, NOW));
  assert.equal(supported.allowedEventDays, null);
  assert.equal(supported.allowedHallIds, null);

  for (const context of [SUBMIT_CONTEXT, { ...SUBMIT_CONTEXT, supportsIntakeScope: false }]) {
    const legacy = expectPayload(buildIntakeSubmitPayload(cleared, context, NOW));
    assert.equal('allowedEventDays' in legacy, false);
    assert.equal('allowedHallIds' in legacy, false);
  }
});

/* --------------------------------------------------------------------------
   3. Applying profiles across events
   -------------------------------------------------------------------------- */

test('filterProfileScopeForEvent keeps existing values, reports dropped ones, and falls back when nothing is left', () => {
  assert.deepEqual(filterProfileScopeForEvent({
    profileDays: [OLD_DAY1, DAY2, OLD_DAY2], profileHallIds: [UNKNOWN_HALL_ID, EAST_ID],
    eventDays: EVENT_DAYS, eventHalls: EVENT_HALLS,
  }), {
    scopeRestricted: true, allowedEventDays: [DAY2], allowedHallIds: [EAST_ID],
    droppedDays: 2, droppedHalls: 1, fellBackToAll: false,
  });
  assert.deepEqual(filterProfileScopeForEvent({
    profileDays: [OLD_DAY1], profileHallIds: [UNKNOWN_HALL_ID], eventDays: EVENT_DAYS, eventHalls: EVENT_HALLS,
  }), {
    scopeRestricted: false, allowedEventDays: [], allowedHallIds: [],
    droppedDays: 1, droppedHalls: 1, fellBackToAll: true,
  });
  assert.deepEqual(filterProfileScopeForEvent({
    profileDays: null, profileHallIds: [], eventDays: EVENT_DAYS, eventHalls: EVENT_HALLS,
  }), {
    scopeRestricted: false, allowedEventDays: [], allowedHallIds: [],
    droppedDays: 0, droppedHalls: 0, fellBackToAll: false,
  });
  // Without event lists there is nothing to compare against, so the profile scope is kept.
  assert.deepEqual(filterProfileScopeForEvent({ profileDays: [OLD_DAY1], profileHallIds: [UNKNOWN_HALL_ID] }), {
    scopeRestricted: true, allowedEventDays: [OLD_DAY1], allowedHallIds: [UNKNOWN_HALL_ID],
    droppedDays: 0, droppedHalls: 0, fellBackToAll: false,
  });
});

test('applyProfileToIntakeFormRules keeps reusable halls, drops days of another event, and reports fallbacks', () => {
  const { initialIntakeFormRules, applyProfileToIntakeFormRules } = rulesMod;
  type FilterInfo = { droppedDays: number; droppedHalls: number; fellBackToAll: boolean };
  const created = initialIntakeFormRules(FORM_CONTEXT, undefined, NOW);
  const apply = (profile: CustomerPortalProfile, current = created) => {
    const reports: FilterInfo[] = [];
    const next = applyProfileToIntakeFormRules(current, profile, [], {
      currentEventId: SCOPE.eventId,
      nowMs: NOW,
      eventDays: EVENT_DAYS,
      eventHalls: EVENT_HALLS,
      onScopeFiltered: info => { reports.push(info); },
    });
    const { scopeRestricted, allowedEventDays, allowedHallIds } = next;
    return { scope: { scopeRestricted, allowedEventDays, allowedHallIds }, reports };
  };

  const sameEvent = apply(makeProfile({
    sourceEventId: SCOPE.eventId, intakeAllowedEventDays: [DAY2, DAY1], intakeAllowedHallIds: [WEST_ID],
  }));
  assert.deepEqual(sameEvent.scope, {
    scopeRestricted: true, allowedEventDays: [DAY1, DAY2], allowedHallIds: [WEST_ID],
  });
  assert.deepEqual(sameEvent.reports, []);

  const crossEvent = apply(makeProfile({
    intakeAllowedEventDays: [OLD_DAY1, OLD_DAY2], intakeAllowedHallIds: [WEST_ID, EAST_ID],
  }));
  assert.deepEqual(crossEvent.scope, {
    scopeRestricted: true, allowedEventDays: [], allowedHallIds: [EAST_ID, WEST_ID],
  });
  assert.deepEqual(crossEvent.reports, [{ droppedDays: 2, droppedHalls: 0, fellBackToAll: false }]);

  const nothingLeft = apply(makeProfile({
    intakeAllowedEventDays: [OLD_DAY1], intakeAllowedHallIds: [UNKNOWN_HALL_ID],
  }));
  assert.deepEqual(nothingLeft.scope, { scopeRestricted: false, allowedEventDays: [], allowedHallIds: [] });
  assert.deepEqual(nothingLeft.reports, [{ droppedDays: 1, droppedHalls: 1, fellBackToAll: true }]);

  // An unrestricted profile replaces the restriction already in the form, without a warning.
  const restricted = { ...created, scopeRestricted: true, allowedEventDays: [DAY1], allowedHallIds: [EAST_ID] };
  const reopened = apply(makeProfile(), restricted);
  assert.deepEqual(reopened.scope, { scopeRestricted: false, allowedEventDays: [], allowedHallIds: [] });
  assert.deepEqual(reopened.reports, []);
});

/* --------------------------------------------------------------------------
   4. #portal auto selection
   -------------------------------------------------------------------------- */

const usableHall = (hall: EventHall, day: string | null) => ({ id: hall.id, day, name: hall.name, venueName: hall.venueName });
const scopeHall = (hall: EventHall) => ({ id: hall.id, name: hall.name, venueName: hall.venueName });
const EAST_KEY = JSON.stringify([EAST.venueName, EAST.name]);
const WEST_KEY = JSON.stringify([WEST.venueName, WEST.name]);

test('resolvePortalScopeAutoSelect picks the only open day from the catalog or from the link scope', () => {
  assert.equal(resolvePortalScopeAutoSelect({ catalogDays: [null, DAY1] }).uniqueOpenDay, DAY1);
  assert.equal(resolvePortalScopeAutoSelect({ catalogDays: [], allowedEventDays: [DAY2] }).uniqueOpenDay, DAY2);
  assert.equal(resolvePortalScopeAutoSelect({ allowedEventDays: [DAY2] }).uniqueOpenDay, DAY2);
  // The catalog can still list days that only hold existing read-only tasks.
  assert.equal(
    resolvePortalScopeAutoSelect({ catalogDays: [DAY1, DAY2], allowedEventDays: [DAY2] }).uniqueOpenDay,
    DAY2,
  );

  assert.deepEqual(resolvePortalScopeAutoSelect({ catalogDays: [DAY1, DAY2], allowedEventDays: [DAY1, DAY2] }), {
    uniqueOpenDay: null, uniqueOpenHall: null, filterAutoDay: '', filterAutoHallKey: '', hasSingleAutoSelected: false,
  });
  assert.equal(resolvePortalScopeAutoSelect({}).hasSingleAutoSelected, false);
});

test('resolvePortalScopeAutoSelect picks the only usable hall or the only allowed hall', () => {
  const onlyUsable = resolvePortalScopeAutoSelect({ catalogDays: [DAY1], usableHalls: [usableHall(EAST, DAY1)] });
  assert.deepEqual(onlyUsable.uniqueOpenHall, usableHall(EAST, DAY1));
  assert.equal(onlyUsable.hasSingleAutoSelected, true);

  // One hall over two days is still one hall, but it does not decide the day.
  const twoDays = resolvePortalScopeAutoSelect({
    catalogDays: [DAY1, DAY2], usableHalls: [usableHall(EAST, DAY1), usableHall(EAST, DAY2)],
  });
  assert.equal(twoDays.uniqueOpenDay, null);
  assert.deepEqual(twoDays.uniqueOpenHall, usableHall(EAST, null));

  const allowedAmongMany = resolvePortalScopeAutoSelect({
    catalogDays: [DAY2],
    usableHalls: [usableHall(EAST, DAY2), usableHall(WEST, DAY2)],
    allowedHalls: [scopeHall(WEST)],
  });
  assert.deepEqual(allowedAmongMany.uniqueOpenHall, usableHall(WEST, DAY2));

  const allowedWithoutCatalog = resolvePortalScopeAutoSelect({
    allowedEventDays: [DAY1], usableHalls: [], allowedHalls: [scopeHall(EAST)],
  });
  assert.deepEqual(allowedWithoutCatalog.uniqueOpenHall, usableHall(EAST, DAY1));

  const ambiguous = resolvePortalScopeAutoSelect({
    catalogDays: [DAY2], usableHalls: [usableHall(EAST, DAY2), usableHall(WEST, DAY2)],
  });
  assert.equal(ambiguous.uniqueOpenHall, null);
  assert.equal(ambiguous.filterAutoHallKey, '');
});

test('resolvePortalScopeAutoSelect preselects list filters only when no existing task would be hidden', () => {
  const select = (taskDays: (string | null)[], taskHallKeys: string[]) => resolvePortalScopeAutoSelect({
    catalogDays: [DAY1],
    allowedEventDays: [DAY1],
    usableHalls: [usableHall(EAST, DAY1)],
    allowedHalls: [scopeHall(EAST)],
    taskDays,
    taskHallKeys,
  });
  const filters = (taskDays: (string | null)[], taskHallKeys: string[]) => {
    const { filterAutoDay, filterAutoHallKey } = select(taskDays, taskHallKeys);
    return { filterAutoDay, filterAutoHallKey };
  };

  assert.deepEqual(filters([], []), { filterAutoDay: DAY1, filterAutoHallKey: EAST_KEY });
  assert.deepEqual(filters([DAY1, DAY1], [EAST_KEY]), { filterAutoDay: DAY1, filterAutoHallKey: EAST_KEY });

  // Read-only tasks outside the scope keep the matching filter open.
  assert.deepEqual(filters([DAY1, DAY2], [EAST_KEY]), { filterAutoDay: '', filterAutoHallKey: EAST_KEY });
  assert.deepEqual(filters([DAY1], [EAST_KEY, WEST_KEY]), { filterAutoDay: DAY1, filterAutoHallKey: '' });
  assert.deepEqual(filters([DAY1, null], [WEST_KEY]), { filterAutoDay: '', filterAutoHallKey: '' });

  // The add form can still preselect the open location in that case.
  const withOutsideTasks = select([DAY2], [WEST_KEY]);
  assert.equal(withOutsideTasks.uniqueOpenDay, DAY1);
  assert.equal(withOutsideTasks.uniqueOpenHall?.id, EAST_ID);
});

/* --------------------------------------------------------------------------
   5. #portal AI scope detection
   -------------------------------------------------------------------------- */

type AiLocation = Parameters<typeof detectPortalAiScopeMismatch>[0]['payload'];
const EMPTY_LOCATION: AiLocation = { eventDay: null, hallId: null, hallName: null, boothCode: null };
const PORTAL_SCOPE = { allowedEventDays: [DAY1, DAY2], allowedHalls: [scopeHall(EAST)] };

function detect(
  location: Partial<AiLocation>,
  options: Partial<Omit<Parameters<typeof detectPortalAiScopeMismatch>[0], 'payload'>> = {},
) {
  return detectPortalAiScopeMismatch({
    scope: PORTAL_SCOPE,
    matched: false,
    lockedDayBlocked: false,
    ...options,
    payload: { ...EMPTY_LOCATION, ...location },
  });
}

test('detectPortalAiScopeMismatch stays silent for unrestricted links, matched results, and locked days', () => {
  const outside = { eventDay: DAY3, hallId: WEST_ID, hallName: WEST.name, boothCode: '西あ12a' };
  for (const scope of [{}, { allowedEventDays: null, allowedHalls: null }, { allowedEventDays: [], allowedHalls: null }]) {
    assert.equal(hasPortalScopeRestriction(scope), false);
    assert.equal(detect(outside, { scope }), null);
  }
  // An explicit empty hall array means all selected halls were archived — still restricted, never unrestricted.
  assert.equal(hasPortalScopeRestriction({ allowedEventDays: null, allowedHalls: [] }), true);
  assert.equal(hasPortalScopeRestriction(PORTAL_SCOPE), true);
  assert.equal(detect(outside, { matched: true }), null);
  assert.equal(detect(outside, { lockedDayBlocked: true }), null);
  assert.equal(detect({}), null, 'no recognized location is not a mismatch');
});

test('detectPortalAiScopeMismatch reports days and halls outside the open scope', () => {
  assert.deepEqual(detect({ eventDay: DAY3, boothCode: 'A01a' }), { kind: 'day_out_of_scope', detectedDay: DAY3 });

  assert.deepEqual(detect({ eventDay: DAY1, hallId: WEST_ID, hallName: WEST.name }), {
    kind: 'hall_out_of_scope', detectedHall: WEST.name,
  });
  assert.deepEqual(detect({ hallId: WEST_ID }), { kind: 'hall_out_of_scope', detectedHall: WEST_ID });
  assert.deepEqual(detect({ hallName: ` ${WEST.name} ` }), { kind: 'hall_out_of_scope', detectedHall: WEST.name });
});

test('detectPortalAiScopeMismatch trusts an open hall ID over its alias and reports unmatched booths', () => {
  assert.equal(detect({ hallId: EAST_ID, hallName: 'East Hall 1' }, { usableHallIds: [EAST_ID] }), null);

  assert.deepEqual(detect({ eventDay: DAY1, hallId: EAST_ID, hallName: 'East Hall 1', boothCode: ' A99b ' }), {
    kind: 'booth_out_of_scope', detectedBoothCode: 'A99b',
  });
  // A short hall name still refers to the open hall, so only the booth is reported.
  assert.deepEqual(detect({ hallName: '東1', boothCode: 'A99b' }), {
    kind: 'booth_out_of_scope', detectedBoothCode: 'A99b',
  });
  assert.deepEqual(detect({ boothCode: 'A99b' }, { scope: { allowedEventDays: [DAY1] } }), {
    kind: 'booth_out_of_scope', detectedBoothCode: 'A99b',
  });
});

test('formatPortalScopeSummaryText describes restricted and open scopes in all three languages', () => {
  const expected: Record<SupportedLocale, { full: string; daysOnly: string; hallsOnly: string; open: string }> = {
    'zh-CN': {
      full: `第 1 天 · 12/30、第 2 天 · 12/31 · ${VENUE} · 東1ホール`,
      daysOnly: '第 2 天 · 12/31',
      hallsOnly: `${VENUE} · 東1ホール、${VENUE} · 西1ホール`,
      open: '全部举办日 · 全部展厅',
    },
    ja: {
      full: `1日目 · 12/30、2日目 · 12/31 · ${VENUE} · 東1ホール`,
      daysOnly: '2日目 · 12/31',
      hallsOnly: `${VENUE} · 東1ホール、${VENUE} · 西1ホール`,
      open: '全開催日 · 全ホール',
    },
    en: {
      full: `Day 1 · Dec 30, Day 2 · Dec 31 · ${VENUE} · 東1ホール`,
      daysOnly: 'Day 2 · Dec 31',
      hallsOnly: `${VENUE} · 東1ホール, ${VENUE} · 西1ホール`,
      open: 'All days · All halls',
    },
  };
  for (const locale of SUPPORTED_LOCALES) {
    const format = (scope: Parameters<typeof formatPortalScopeSummaryText>[0]) =>
      formatPortalScopeSummaryText(scope, EVENT_DAYS, locale);
    assert.equal(format({ ...PORTAL_SCOPE, allowedEventDays: [DAY2, DAY1] }), expected[locale].full, locale);
    assert.equal(format({ allowedEventDays: [DAY2] }), expected[locale].daysOnly, locale);
    assert.equal(format({ allowedHalls: [scopeHall(EAST), scopeHall(WEST)] }), expected[locale].hallsOnly, locale);
    assert.equal(format({}), expected[locale].open, locale);
  }
});

/* --------------------------------------------------------------------------
   6. i18n completeness, placeholders, line limits, and the lock reason
   -------------------------------------------------------------------------- */

type Catalogs = Record<SupportedLocale, Readonly<Record<string, string>>>;
const TASKS: Catalogs = { 'zh-CN': tasksZh, ja: tasksJa, en: tasksEn };
const PORTAL: Catalogs = { 'zh-CN': portalZh, ja: portalJa, en: portalEn };

const TASK_SCOPE_KEYS = [
  'cpinScopeHeading', 'cpinScopeModeAria', 'cpinScopeModeAll', 'cpinScopeModeCustom', 'cpinScopeAllSummary',
  'cpinScopeDaysGroupTitle', 'cpinScopeDaysAllHint', 'cpinScopeHallsGroupTitle', 'cpinScopeHallsAllHint',
  'cpinScopeClearSelection', 'cpinScopeNoEventDaysHint', 'cpinScopeNoEventHallsHint', 'cpinScopeHallMappedDays',
  'cpinScopeHallUnmapped', 'cpinScopeEmptyGuide', 'cpinScopeSwitchBackAllBtn', 'cpinScopeStatsSummary',
  'cpinScopeZeroMapsWarn', 'cpinScopeEmptyError', 'cpinDbNoScopeError', 'cpinScopeCrossEventFallbackNote',
  'cpinScopeCrossEventFilteredNote', 'cpinScopeDayChipLabel', 'cpinScopeCardDaysPrefix', 'cpinScopeCardHallsPrefix',
  'cpinScopeCardHallFallback', 'cpinScopeHubBadge', 'cpinScopePresetInvalidReason',
];
const PORTAL_SCOPE_KEYS = [
  'lockOutOfPortalScope', 'rowOutOfScopeChip',
  'portalScopeAllDays', 'portalScopeAllHalls', 'portalScopeNoAvailableHalls',
  'intakeScopeAria', 'intakeScopeTitle', 'intakeScopeDaysLabel', 'intakeScopeHallsLabel',
  'intakeScopeAllDays', 'intakeScopeAllHalls', 'intakeScopeNoAvailableHalls', 'intakeScopeHint',
  'addScopeBannerTitle',
  'aiScopeDayOutOfRangeNotice', 'aiScopeHallOutOfRangeNotice', 'aiScopeBoothOutOfRangeNotice',
  'aiScopeUnmatchedGeneralNotice',
];

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();

/** Reads the raw catalogs, because the translator hides a missing ja / en message behind the zh text. */
function assertCatalogKeys(catalogs: Catalogs, keys: readonly string[], prefix: RegExp) {
  for (const locale of SUPPORTED_LOCALES) {
    const catalog = catalogs[locale];
    const present = Object.keys(catalog).filter(key => prefix.test(key)).sort();
    assert.deepEqual(present, [...keys].sort(), `${locale}: scope keys`);
    for (const key of keys) {
      assert.ok(catalog[key].trim(), `${locale}: ${key} is blank`);
      assert.deepEqual(placeholders(catalog[key]), placeholders(catalogs['zh-CN'][key]), `${locale}: ${key} placeholders`);
      if (locale !== 'zh-CN') assert.notEqual(catalog[key], catalogs['zh-CN'][key], `${locale}: ${key} is untranslated`);
    }
  }
}

test('tasks catalogs contain all 28 intake scope messages with matching placeholders', () => {
  assert.equal(new Set(TASK_SCOPE_KEYS).size, 28);
  assertCatalogKeys(TASKS, TASK_SCOPE_KEYS, /^(cpinScope|cpinDbNoScopeError$)/);
  assert.deepEqual(placeholders(tasksZh.cpinScopeStatsSummary), ['days', 'halls', 'maps']);
  assert.deepEqual(placeholders(tasksZh.cpinScopeDayChipLabel), ['date', 'index']);
});

test('portal catalogs contain every scope message with matching placeholders', () => {
  assertCatalogKeys(
    PORTAL,
    PORTAL_SCOPE_KEYS,
    /^(lockOutOfPortalScope$|rowOutOfScopeChip$|portalScope|intakeScope|addScope|aiScope)/,
  );
  assert.deepEqual(placeholders(portalZh.aiScopeDayOutOfRangeNotice), ['day', 'scope']);
  assert.deepEqual(placeholders(portalZh.aiScopeHallOutOfRangeNotice), ['hall', 'scope']);
  assert.deepEqual(placeholders(portalZh.aiScopeBoothOutOfRangeNotice), ['code', 'scope']);
});

test('portalLockReasonText explains out_of_portal_scope in all three languages', () => {
  // Widened first so the cast also compiles before the lock reason joins the lib union.
  const reason: string = 'out_of_portal_scope';
  for (const locale of SUPPORTED_LOCALES) {
    const text = portalLockReasonText(reason as CustomerPortalLockReason, locale);
    assert.ok(text.trim(), locale);
    assert.equal(text, PORTAL[locale].lockOutOfPortalScope, locale);
  }
});

test('every src/i18n/portal*.ts file stays within 350 lines', () => {
  const i18nDir = new URL('../src/i18n/', import.meta.url);
  const files = readdirSync(i18nDir).filter(name => /^portal.*\.ts$/.test(name));
  assert.ok(files.includes('portal.ts') && files.includes('portal-core-zh.ts'));
  for (const name of files) {
    const lineCount = readFileSync(new URL(name, i18nDir), 'utf8').replace(/\r?\n$/, '').split('\n').length;
    assert.ok(lineCount <= 350, `${name}: ${lineCount} lines`);
  }
});

/* --------------------------------------------------------------------------
   7. SSR smoke tests
   -------------------------------------------------------------------------- */

function renderManager(link: IntakeLink, withEventLists = true): string {
  return renderToStaticMarkup(createElement(managerMod.CustomerPortalIntakeManager, {
    scope: SCOPE,
    eventPriorityMode: 'five_tier',
    eventStatus: 'prepared',
    eventEndsAt: null,
    chatRooms: [],
    intakeLinks: [link],
    onCreateIntake() {},
    onEditIntake() {},
    onChanged() {},
    ...(withEventLists ? { eventDays: EVENT_DAYS, eventHalls: EVENT_HALLS } : {}),
  }));
}

function renderHub(intakeLinks: IntakeLink[]): string {
  return renderToStaticMarkup(createElement(hubMod.PortalIntakeHubCard, {
    intakeLinks,
    eventEndsAt: null,
    eventClosed: false,
    isCopied: () => false,
    onCopy() {},
    onOpenManage() {},
    onCreateIntake() {},
    eventDays: EVENT_DAYS,
    eventHalls: EVENT_HALLS,
  }));
}

const countScopeChips = (html: string) => html.split('portal-intake-chip--scope').length - 1;

test('describeIntakeScope localizes days and halls, separates same-name halls, and counts unknown halls', () => {
  const { describeIntakeScope } = managerMod;
  assert.equal(describeIntakeScope({}, EVENT_DAYS, EVENT_HALLS), null);
  assert.equal(describeIntakeScope({ allowedEventDays: [], allowedHallIds: null }, EVENT_DAYS, EVENT_HALLS), null);
  assert.equal(hasActiveIntakeScope({ allowedEventDays: [], allowedHallIds: null }), false);

  const link = { allowedEventDays: [DAY2, DAY1], allowedHallIds: [UNKNOWN_HALL_ID, WEST_ID, EAST_ID] };
  assert.deepEqual(describeIntakeScope(link, EVENT_DAYS, EVENT_HALLS, 'zh-CN'), {
    days: '第 1 天 · 12/30、第 2 天 · 12/31', halls: '東1ホール、西1ホール、1 个指定展厅',
  });
  assert.deepEqual(describeIntakeScope(link, EVENT_DAYS, EVENT_HALLS, 'ja'), {
    days: '1日目 · 12/30、2日目 · 12/31', halls: '東1ホール、西1ホール、指定ホール 1か所',
  });
  assert.deepEqual(describeIntakeScope(link, EVENT_DAYS, EVENT_HALLS, 'en'), {
    days: 'Day 1 · Dec 30, Day 2 · Dec 31', halls: '東1ホール, 西1ホール, Selected halls: 1',
  });

  const sameName = [EAST, { ...WEST, name: EAST.name, venueName: 'インテックス大阪' }];
  assert.deepEqual(describeIntakeScope({ allowedHallIds: [WEST_ID] }, EVENT_DAYS, sameName), {
    days: '', halls: 'インテックス大阪 · 東1ホール',
  });
});

test('CustomerPortalIntakeManager shows scope chips only for restricted parent links', () => {
  const open = renderManager(makeLink());
  assert.match(open, /冬季公开招单/);
  assert.equal(countScopeChips(open), 0);
  assert.equal(open.includes('限定举办日：'), false);
  assert.equal(open.includes('限定展厅：'), false);

  const both = renderManager(makeLink({ allowedEventDays: [DAY1], allowedHallIds: [UNKNOWN_HALL_ID, EAST_ID] }));
  assert.equal(countScopeChips(both), 2);
  assert.ok(both.includes('限定举办日：第 1 天 · 12/30<'));
  assert.ok(both.includes('限定展厅：東1ホール、1 个指定展厅<'));

  const daysOnly = renderManager(makeLink({ allowedEventDays: [DAY1, DAY2] }));
  assert.equal(countScopeChips(daysOnly), 1);
  assert.ok(daysOnly.includes('限定举办日：第 1 天 · 12/30、第 2 天 · 12/31<'));
  assert.equal(daysOnly.includes('限定展厅：'), false);

  // Without the event lists the card falls back to the raw date and a hall count.
  const noLists = renderManager(makeLink({ allowedEventDays: [DAY1], allowedHallIds: [EAST_ID, WEST_ID] }), false);
  assert.ok(noLists.includes(`限定举办日：${DAY1}<`));
  assert.ok(noLists.includes('限定展厅：2 个指定展厅<'));
});

test('PortalIntakeHubCard shows the limited scope badge only when the primary parent link is restricted', () => {
  const restrictedLink = makeLink({ allowedEventDays: [DAY1], allowedHallIds: [EAST_ID] });

  const open = renderHub([makeLink()]);
  assert.match(open, /冬季公开招单/);
  assert.equal(countScopeChips(open), 0);
  assert.equal(open.includes('>限定范围<'), false);

  const restricted = renderHub([restrictedLink]);
  assert.equal(countScopeChips(restricted), 1);
  assert.ok(restricted.includes('>限定范围<'));
  assert.match(restricted, /title="限定举办日：第 1 天 · 12\/30\s限定展厅：東1ホール"/);

  // The badge follows the live link on display, not a disabled one.
  const disabledRestricted = renderHub([
    { ...restrictedLink, intakeId: '00000000-0000-4000-8000-000000000302', status: 'revoked' },
    makeLink(),
  ]);
  assert.equal(disabledRestricted.includes('>限定范围<'), false);
});

const EAST_BOOTH_DAY1 = '00000000-0000-4000-8000-0000000000b1';
const EAST_BOOTH_DAY2 = '00000000-0000-4000-8000-0000000000b2';

const eastCatalogHall = (day: string, boothId: string): CustomerPortalCatalog['halls'][number] => ({
  id: EAST_ID, day, name: EAST.name, venueName: VENUE, mapId: null, canAdd: true, boothsLoaded: true,
  booths: [{ id: boothId, code: 'A-01a', prefix: 'A', number: 1, suffix: 'a' }],
});

const PORTAL_CATALOG: CustomerPortalCatalog = {
  days: [DAY1, DAY2],
  canAdd: true,
  halls: [eastCatalogHall(DAY1, EAST_BOOTH_DAY1), eastCatalogHall(DAY2, EAST_BOOTH_DAY2)],
};

const notCalled = async (): Promise<never> => { throw new Error('not used while rendering'); };
const makeImageDraft = (): AddDemandFormProps['draft'] => ({ add() {}, commit() {}, retain() {}, pending: () => [] });
const PORTAL_ACTIONS: PortalActions = {
  edit: notCalled,
  add: notCalled,
  updateBoothPriority: notCalled,
  uploadDemandImage: notCalled,
  discardDemandImages() {},
  getEditDraft: makeImageDraft,
  signedUrls: new Map(),
  failedImagePaths: new Set(),
  onImageError() {},
  onRetryImage() {},
  onOpenPreview() {},
  reportError: () => '',
  reload() {},
};

function renderAddForm(
  compact: boolean,
  scope: Pick<AddDemandFormProps, 'allowedEventDays' | 'allowedHalls'>,
): string {
  return renderToStaticMarkup(createElement(addFormMod.AddDemandForm, {
    scene: 'crisp',
    compact,
    client: null,
    token: null,
    sessionKey: 1,
    draft: makeImageDraft(),
    sessions: { current: new Map() },
    transitioning: false,
    catalog: dictionaryMod.portalCatalogIndex(PORTAL_CATALOG, []),
    productQuickPresets: [],
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    effectiveAi: { aiAutofillEnabled: false, allowedAiModels: null, allowAiVision: false, allowCatalogImageUpload: false },
    priorityMode: 'five_tier',
    allowedPriorities: ['must', 'high', 'normal', 'low', 'casual'],
    frozenDays: [],
    days: EVENT_DAYS,
    target: {},
    actions: PORTAL_ACTIONS,
    onClose() {},
    onAdded: async () => {},
    onDirtyChange() {},
    detectSourceUrl: () => null,
    ...scope,
  }));
}

test('AddDemandForm shows the open scope as one quiet caption and nothing for unrestricted links', () => {
  const captionText = `<span>当前链接开放范围：</span><span>第 1 天 · 12/30、第 2 天 · 12/31 · ${VENUE} · 東1ホール</span></p>`;

  const desktop = renderAddForm(false, PORTAL_SCOPE);
  const desktopHeader = desktop.match(/<header class="customer-portal-detail__head">.*?<\/header>/s)?.[0] ?? '';
  assert.match(desktopHeader, /<div class="customer-portal-detail__head-main"><h2[^>]*>[^<]+<\/h2><p class="customer-portal-detail__scope-caption">/);
  assert.ok(desktopHeader.includes(captionText));
  assert.equal(desktop.includes('customer-portal-detail__scope-caption--compact'), false);

  // The sheet has its own title, so the caption is the first line of the form.
  const mobile = renderAddForm(true, PORTAL_SCOPE);
  assert.equal(mobile.includes('customer-portal-detail__head"'), false);
  assert.match(
    mobile,
    /^<div class="customer-portal-detail customer-portal-detail--add"[^>]*><p class="customer-portal-detail__scope-caption customer-portal-detail__scope-caption--compact">/,
  );
  assert.ok(mobile.includes(captionText));

  for (const html of [desktop, mobile]) {
    assert.equal(html.split('<p class="customer-portal-detail__scope-caption').length - 1, 1, 'one caption');
    for (const removed of ['customer-portal-detail__scope-strip', 'customer-portal__scope-bar', '已自动预选']) {
      assert.equal(html.includes(removed), false, removed);
    }
  }

  for (const compact of [false, true]) {
    const open = renderAddForm(compact, { allowedEventDays: null, allowedHalls: null });
    assert.ok(open.includes('customer-portal-detail__form'), 'the form itself still renders');
    assert.equal(open.includes('customer-portal-detail__scope-caption'), false);
  }
});

test('CustomerPortalPage no longer renders the portal scope bar', () => {
  const source = readFileSync(new URL('../src/components/CustomerPortalPage.tsx', import.meta.url), 'utf8');
  // The module path stays: it still provides the KPI cards and the scope filters.
  assert.doesNotMatch(source, /\bPortalScopeBar\b(?!\.tsx)/);
  assert.equal(source.includes('customer-portal__scope-bar'), false);
});

test('CustomerPortalPage trusts a bare booth code only for mapped tasks in halls that are still loading', () => {
  const source = readFileSync(new URL('../src/components/CustomerPortalPage.tsx', import.meta.url), 'utf8');
  assert.match(
    source,
    /const canUseUnloadedFallback = Boolean\(task\.boothIsMapped && location && location\.boothsLoaded === false && task\.boothCode\);/,
  );
  assert.match(source, /const canAddHere = canAdd && Boolean\(location && \(booth \|\| canUseUnloadedFallback\)\);/);
  // Both entries share the gate, and opening a booth still loads its day.
  assert.match(source, /onAdd=\{canAddHere && boothAddTarget \?/);
  assert.match(source, /onAiAdd=\{canAddHere && canUseAi && boothAddTarget \?/);
  assert.match(source, /void ensureDayLoaded\(task\.row\.eventDay \?\? null\);/);
});

test('the mobile portal bar wraps its actions under the chat tabs and reserves room for both rows', () => {
  const css = readFileSync(new URL('../src/components/customer-portal-mobile.css', import.meta.url), 'utf8');
  assert.match(css, /\.portal-mobile-thumb:has\(> \.customer-portal__view-tabs\) \{ flex-wrap: wrap;/);
  // An `auto` basis makes the bar wrap at label width; a zero basis would squeeze the tabs instead.
  assert.match(css, /\.portal-mobile-thumb \.customer-portal__view-tabs \{ flex: 999 1 auto;/);
  assert.match(
    css,
    /\.customer-portal\[data-active-tab='demands'\]:has\(\.customer-portal__chat-pane\) \.customer-portal__main \{\s*padding-bottom: calc\(134px \+ env\(safe-area-inset-bottom\)\);/,
  );
});

const PORTAL_INFO: CustomerPortalInfo = {
  linkId: '00000000-0000-4000-8000-000000000401',
  eventName: 'C109',
  eventStatus: 'prepared',
  eventClosed: false,
  eventFinalized: false,
  customerName: '测试客户',
  accessMode: 'editable',
  effectiveCanEdit: true,
  expiresAt: null,
  tokenHint: 'abcd',
  revision: '1',
  days: EVENT_DAYS,
  frozenDays: [],
  allowRealtimeImport: true,
  cutoffLocked: false,
  writeLockReason: null,
  hasValidCustomerName: true,
  fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
  priorityMode: 'off',
  supportsBoothPriority: false,
  allowedPriorities: [],
  notice: null,
  showProductQuickPresets: false,
  productQuickPresets: [],
  chatRooms: [],
};

const PORTAL_TASK: CustomerPortalTask = {
  taskId: '00000000-0000-4000-8000-000000000501',
  taskVersion: '1',
  requestId: '00000000-0000-4000-8000-000000000502',
  eventBoothId: EAST_BOOTH_DAY1,
  eventMapId: '00000000-0000-4000-8000-000000000503',
  boothIsMapped: true,
  eventDay: DAY1,
  venueName: VENUE,
  hallName: EAST.name,
  boothCode: 'A-01a',
  boothName: '星屑工房',
  boothInfoUrl: null,
  itemName: '新刊',
  quantityRequested: 1,
  unitLabel: '',
  referenceUnitPriceMinor: 1000,
  maxUnitPriceMinor: null,
  priority: 'normal',
  note: null,
  demandImages: [],
  externalImages: [],
  executionStatus: 'assigned',
  resultStatus: 'not_recorded',
  provisional: null,
  purchase: null,
  pendingAllocation: false,
  settlementFrozen: false,
  settlementLocationLocked: false,
  locked: false,
  priorityLocked: false,
  lockReason: null,
};

test('BoothDetail offers both the manual and the AI entry, and only while adding is allowed', () => {
  const render = (canAdd: boolean, handlers: { onAdd?: () => void; onAiAdd?: () => void }, compact = false) =>
    renderToStaticMarkup(createElement(taskDetailsMod.BoothDetail, {
      scene: 'crisp',
      compact,
      task: PORTAL_TASK,
      boothTasks: [PORTAL_TASK],
      portal: PORTAL_INFO,
      canEdit: true,
      canAdd,
      actions: PORTAL_ACTIONS,
      onClose() {},
      onOpenTask() {},
      onBoothPriorityUpdated() {},
      ...handlers,
    }));
  const onAdd = () => {};
  const onAiAdd = () => {};
  assert.equal(portalZh.boothAddDemandBtn, '为此摊位新增需求');
  assert.equal(portalZh.boothAiAddDemandBtn, 'AI 识别追加');

  for (const compact of [false, true]) {
    const actions = render(true, { onAdd, onAiAdd }, compact).split('customer-portal-detail__booth-actions')[1] ?? '';
    assert.equal(actions.split('<button').length - 1, 2);
    assert.ok(actions.includes(portalZh.boothAddDemandBtn));
    assert.ok(actions.includes(portalZh.boothAiAddDemandBtn));
  }

  const manualOnly = render(true, { onAdd });
  assert.ok(manualOnly.includes(portalZh.boothAddDemandBtn));
  assert.equal(manualOnly.includes(portalZh.boothAiAddDemandBtn), false);

  assert.equal(render(false, { onAdd, onAiAdd }).includes('customer-portal-detail__booth-actions'), false);
});
