import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isCustomerPortalIntakeChildExpiryMode,
  type CustomerPortalIntakeChildExpiryMode,
} from '../src/lib/customer-portal-intake-model.ts';
import {
  createCustomerPortalIntakeLink,
  serializeIntakePayload,
  updateCustomerPortalIntakeLink,
  type CustomerPortalIntakeLinkPayloadInput,
} from '../src/lib/customer-portal-intake.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  decodeCustomerPortalIntakeLinkSummary,
  loadCustomerPortalLinks,
} from '../src/lib/customer-portal.ts';

const teamId = '10000000-0000-4000-8000-000000000001';
const eventId = '10000000-0000-4000-8000-000000000002';
const userId = '10000000-0000-4000-8000-000000000003';
const intakeId = '10000000-0000-4000-8000-000000000004';
const operationId = '10000000-0000-4000-8000-000000000005';
const token = 'a'.repeat(64);
const timestamp = '2099-04-19T02:00:00+09:00';
const signal = new AbortController().signal;
const input = {
  maxClaims: 0, maxVisits: 0, verificationMode: 'none', accessMode: 'editable', childExpiryMode: 'until_event_end',
} satisfies CustomerPortalIntakeLinkPayloadInput;
const summary = {
  intakeId, label: 'Public intake', status: 'active', token, tokenHint: token.slice(-4), expiresAt: null, revokedAt: null,
  maxClaims: 0, claimCount: 0, maxVisits: 0, visitCount: 0, activeSpawnedCount: 0, spawnedWithRecordedCount: 0,
  verificationMode: 'none', verificationQuestion: '', passcode: '', answers: [], accessMode: 'editable',
  childExpiryMode: 'until_event_end', childExpiryDays: null, allowRealtimeImportOverride: null, cutoffLocked: false,
  effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, fieldPolicyOverride: null, effectiveNotice: null,
  noticeOverride: null, chatPermissionsOverride: false, chatPermissions: [], effectiveChatPermissions: [],
  lastClaimedAt: null, lastVisitedAt: null, createdAt: timestamp, updatedAt: timestamp, revision: 1,
};

function mockManager(data: unknown) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'fixture' } }, error: null }) },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return {
        setHeader() { return this; },
        abortSignal: async () => ({ data, error: null }),
      };
    },
  } as unknown as SupabaseClient;
  return { calls, scope: { client, teamId, eventId, userId } };
}

test('the intake expiry type guard accepts exactly the four wire modes', () => {
  const modes: CustomerPortalIntakeChildExpiryMode[] = ['inherit', 'until_event_end', 'days', 'never'];
  for (const mode of modes) assert.equal(isCustomerPortalIntakeChildExpiryMode(mode), true);
  for (const value of [null, undefined, 3, {}, '', 'event_end', 'DAYS']) {
    assert.equal(isCustomerPortalIntakeChildExpiryMode(value), false);
  }
});

test('intake payloads serialize day counts only for days mode and reject invalid settings', () => {
  for (const mode of ['inherit', 'until_event_end', 'never'] as const) {
    const payload = serializeIntakePayload({ ...input, childExpiryMode: mode, childExpiryDays: 7 });
    assert.equal(payload.childExpiryMode, mode);
    assert.equal(payload.childExpiryDays, null);
  }
  for (const days of [1, 365]) {
    const payload = serializeIntakePayload({ ...input, childExpiryMode: 'days', childExpiryDays: days });
    assert.equal(payload.childExpiryMode, 'days');
    assert.equal(payload.childExpiryDays, days);
  }
  for (const days of [0, 366, 1.5, null, undefined]) {
    assert.throws(() => serializeIntakePayload({ ...input, childExpiryMode: 'days', childExpiryDays: days }), /1 至 365/);
  }
  assert.throws(() => serializeIntakePayload({
    ...input, childExpiryMode: 'event_end' as CustomerPortalIntakeChildExpiryMode,
  }), /有效期模式无效/);
});

test('manager create and update RPCs send event-end expiry and decode the saved summary', async () => {
  const create = mockManager({ intakeLink: summary, token });
  const created = await createCustomerPortalIntakeLink(create.scope, input, operationId, signal);
  const args = { p_team_id: teamId, p_event_id: eventId, p_operation_id: operationId, p_payload: serializeIntakePayload(input) };
  assert.deepEqual(create.calls, [{ name: 'create_customer_portal_intake_link', args }]);
  assert.equal(created.token, token);
  assert.equal(created.intakeLink.childExpiryMode, 'until_event_end');
  assert.equal(created.intakeLink.childExpiryDays, null);

  const update = mockManager({ intakeLink: { ...summary, revision: 2 } });
  const updated = await updateCustomerPortalIntakeLink(update.scope, { intakeId, expectedRevision: 1, payload: input }, operationId, signal);
  assert.deepEqual(update.calls, [{
    name: 'update_customer_portal_intake_link', args: { ...args, p_intake_id: intakeId, p_expected_revision: 1 },
  }]);
  assert.equal(updated.revision, 2);
  assert.equal(updated.childExpiryMode, 'until_event_end');
  assert.equal(updated.childExpiryDays, null);
});

test('intake summaries require a day count in 1..365 exactly when the mode is days', () => {
  for (const mode of ['until_event_end', 'inherit', 'never']) {
    assert.equal(decodeCustomerPortalIntakeLinkSummary({ ...summary, childExpiryMode: mode }).childExpiryMode, mode);
    assert.throws(() => decodeCustomerPortalIntakeLinkSummary({ ...summary, childExpiryMode: mode, childExpiryDays: 3 }));
  }
  for (const days of [1, 365]) {
    assert.equal(decodeCustomerPortalIntakeLinkSummary({ ...summary, childExpiryMode: 'days', childExpiryDays: days }).childExpiryDays, days);
  }
  for (const days of [null, 0, 366, 2.5]) {
    assert.throws(() => decodeCustomerPortalIntakeLinkSummary({ ...summary, childExpiryMode: 'days', childExpiryDays: days }));
  }
  assert.throws(() => decodeCustomerPortalIntakeLinkSummary({ ...summary, childExpiryMode: 'event_end' }));
});

const listResponse = {
  eventId, eventName: 'Fixture', eventStatus: 'active', customers: [], links: [], recentEvents: [],
  intakeLinks: [{ ...summary, childExpiryMode: 'never' }],
};

test('the list RPC prefers extended intake links for dated and undated events', async () => {
  for (const eventEndsAt of [timestamp, null]) {
    const { scope, calls } = mockManager({ ...listResponse, eventEndsAt, extendedIntakeLinks: [summary] });
    const result = await loadCustomerPortalLinks(scope, signal);
    assert.deepEqual(calls, [{ name: 'list_customer_portal_links', args: { p_team_id: teamId, p_event_id: eventId } }]);
    assert.equal(result.supportsIntakeUntilEventEnd, true);
    assert.equal(result.eventEndsAt, eventEndsAt);
    assert.equal(result.intakeLinks?.[0].childExpiryMode, 'until_event_end');
  }
});

test('the list RPC requires both capability fields and uses legacy intake links when the extended array is absent', async () => {
  for (const fields of [{}, { eventEndsAt: timestamp }, { extendedIntakeLinks: [summary] }]) {
    const { scope } = mockManager({ ...listResponse, ...fields });
    const result = await loadCustomerPortalLinks(scope, signal);
    assert.equal(result.supportsIntakeUntilEventEnd, false);
    assert.equal(Object.hasOwn(result, 'eventEndsAt'), 'eventEndsAt' in fields);
    assert.equal(result.intakeLinks?.[0].childExpiryMode, 'extendedIntakeLinks' in fields ? 'until_event_end' : 'never');
  }
});

test('the list RPC rejects a present extended intake list that is not an array', async () => {
  for (const extendedIntakeLinks of [null, {}, 'invalid']) {
    const { scope } = mockManager({ ...listResponse, eventEndsAt: timestamp, extendedIntakeLinks });
    await assert.rejects(loadCustomerPortalLinks(scope, signal), /分享链接列表资料无法识别/);
  }
});

test('the list RPC rejects malformed event end timestamps', async () => {
  for (const eventEndsAt of [123, '', 'not-a-timestamp', {}]) {
    const { scope } = mockManager({ ...listResponse, eventEndsAt });
    await assert.rejects(loadCustomerPortalLinks(scope, signal), /分享链接列表资料无法识别/);
  }
});
