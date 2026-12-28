import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
// @ts-expect-error -- shared local database fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, decodeCustomerPortalIntakeLinkSummary,
  portalLockReasonLabel, saveCustomerPortalProfile,
  type CustomerPortalEventHallOption, type CustomerPortalInfo, type CustomerPortalLinksResponse,
  type CustomerPortalLockReason, type CustomerPortalProfile, type CustomerPortalSaveProfileInput,
  type CustomerPortalScopeHallInfo, type CustomerPortalTypedIntakeLinkSummary,
} from '../src/lib/customer-portal.ts';
import {
  decodeIntakeSnapshot, decodeScopeEventDays, decodeScopeHallIds, decodeScopeHalls,
  normalizeScopeEventDays, normalizeScopeHallIds, serializeIntakePayload,
  type CustomerPortalIntakeLinkPayloadInput, type CustomerPortalIntakeSnapshot,
} from '../src/lib/customer-portal-intake.ts';
import { decodeLinksResponse, decodeProfile } from '../src/lib/customer-portal/decode-links.ts';
import { decodePortalSnapshot } from '../src/lib/customer-portal/decode-snapshot.ts';

const team = randomUUID(), event = randomUUID(), manager = randomUUID(), venue = randomUUID();
const hallA = 'aaaa0000-0000-4000-8000-000000000001';
const hallB = 'bbbb0000-0000-4000-8000-000000000002';
const otherHall = randomUUID();
const day1 = '2099-08-11', day2 = '2099-08-12';
const hall: CustomerPortalScopeHallInfo = { id: hallA, name: 'West', venueName: 'Venue' };
const scope = { allowedEventDays: [day1], allowedHallIds: [hallA] };
const selections = {
  allowedEventDays: [day2, day1, day2],
  allowedHallIds: [hallB, hallA.toUpperCase(), hallA],
};
const intake: CustomerPortalIntakeLinkPayloadInput = {
  maxClaims: 0, maxVisits: 0, verificationMode: 'none', accessMode: 'editable', childExpiryMode: 'never',
};
const profileInput: CustomerPortalSaveProfileInput = {
  name: 'Scope', scopeKind: 'public_intake', fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  notice: { enabled: false, title: '', body: '', images: [] },
};
const migration = new URL('../supabase/migrations/20261228130000_fast_ai_context_and_portal_intake_scope.sql', import.meta.url);

test('Wave K migration is UTF-8 without a BOM or CR and uses the application conflict code', async () => {
  const bytes = await readFile(migration);
  assert.equal(bytes.includes(13), false);
  assert.notDeepEqual(bytes.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  const sql = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  assert.match(sql, /PT409/);
  assert.doesNotMatch(sql, /40001/);
});

test('intake payload distinguishes omissions, explicit clears and normalized scope selections', () => {
  const legacy = serializeIntakePayload(intake);
  assert.ok(!('allowedHallIds' in legacy) && !('allowedEventDays' in legacy));
  const clear = { allowedEventDays: null, allowedHallIds: null };
  assert.deepEqual(serializeIntakePayload({ ...intake, ...clear }), { ...legacy, ...clear });
  assert.deepEqual(serializeIntakePayload({ ...intake, ...selections }), {
    ...legacy, allowedEventDays: [day1, day2], allowedHallIds: [hallA, hallB],
  });
  assert.deepEqual(normalizeScopeEventDays(['2028-02-29', '0001-01-01']), ['0001-01-01', '2028-02-29']);
  assert.deepEqual(normalizeScopeHallIds([hallA.toUpperCase(), hallA]), [hallA]);
  for (const allowedEventDays of [[], ['0000-01-01'], ['2026-02-29'], ['2026-04-31'], ['2026-1-01']]) {
    assert.throws(() => serializeIntakePayload({ ...intake, allowedEventDays }));
  }
  for (const allowedHallIds of [[], ['bad'], [hallA, '']]) {
    assert.throws(() => serializeIntakePayload({ ...intake, allowedHallIds }));
  }
});

test('scope decoders reject malformed or repeated wire entries and retain an archived-only hall scope', () => {
  for (const decode of [decodeScopeEventDays, decodeScopeHallIds, decodeScopeHalls]) {
    assert.equal(decode(undefined, 'scope'), undefined);
    assert.equal(decode(null, 'scope'), null);
    for (const invalid of ['x', {}, [null], [1]]) assert.throws(() => decode(invalid, 'scope'), /scope/);
  }
  for (const invalid of [[], [day1, day1], ['2027-02-29']]) assert.throws(() => decodeScopeEventDays(invalid, 'scope'));
  for (const invalid of [[], [hallA, hallA.toUpperCase()], ['bad']]) assert.throws(() => decodeScopeHallIds(invalid, 'scope'));
  assert.deepEqual(decodeScopeHalls([], 'scope'), []);
  for (const invalid of [[hall, hall], [{ ...hall, name: ' ' }], [{ ...hall, venueName: null }], [{ ...hall, id: 'x' }]]) {
    assert.throws(() => decodeScopeHalls(invalid, 'scope'), /scope/);
  }
});

test('legacy, unrestricted and scoped intake and portal snapshots keep different shapes', () => {
  const raw = {
    intakeId: randomUUID(), label: '', eventName: 'Example', eventStatus: 'draft', available: true,
    unavailableReason: null, canRecoverExisting: true, claimCount: 0, maxClaims: 0, accessMode: 'editable',
    verificationMode: 'none', verificationQuestion: '', notice: null, expiresAt: null,
  };
  const portal = {
    linkId: randomUUID(), eventName: 'Example', eventStatus: 'draft', eventClosed: false,
    eventFinalized: false, customerName: 'Buyer', accessMode: 'editable', effectiveCanEdit: true,
    expiresAt: null, tokenHint: 'abcd', revision: '1', days: [day1], frozenDays: [], notice: null,
  };
  const snapshot = (fields: object): CustomerPortalInfo =>
    decodePortalSnapshot({ portal: { ...portal, ...fields }, tasks: [], catalog: null }).portal;
  const preview = (fields: object): CustomerPortalIntakeSnapshot => decodeIntakeSnapshot({ ...raw, ...fields });
  for (const decode of [snapshot, preview]) {
    const old = decode({});
    assert.ok(!('allowedEventDays' in old) && !('allowedHalls' in old));
    assert.equal(decode({ allowedEventDays: null }).allowedEventDays, null);
    assert.equal(decode({ allowedHalls: null }).allowedHalls, null);
    const scoped = decode({ allowedEventDays: [day1], allowedHalls: [hall] });
    assert.deepEqual(scoped.allowedEventDays, [day1]);
    assert.deepEqual(scoped.allowedHalls, [hall]);
    assert.throws(() => decode({ allowedEventDays: [] }));
    assert.throws(() => decode({ allowedHalls: [hall, hall] }));
  }
  const reason: CustomerPortalLockReason = 'out_of_portal_scope';
  assert.equal(portalLockReasonLabel(reason), '不在当前公开招单开放范围内，暂不可修改');
});

test('manager capability is present even with zero halls and all hall metadata is validated', () => {
  const base = { eventId: event, eventName: 'Example', eventStatus: 'draft', customers: [], links: [], recentEvents: [] };
  const decode = (eventHalls: unknown): CustomerPortalLinksResponse => decodeLinksResponse({ ...base, eventHalls }, event);
  const option: CustomerPortalEventHallOption = { ...hall, venueId: venue, sortOrder: 0, mappedDays: [day1, day2] };
  assert.equal(decode(undefined).supportsIntakeScope, false);
  assert.ok(!('eventHalls' in decode(undefined)));
  assert.equal(decode([]).supportsIntakeScope, true);
  assert.deepEqual(decode([option]).eventHalls, [option]);
  assert.deepEqual(decode([{ ...option, mappedDays: [] }]).eventHalls?.[0].mappedDays, []);
  for (const value of [null, {}, [option, { ...option, id: hallA.toUpperCase() }]]) assert.throws(() => decode(value));
  for (const bad of [
    { id: 'bad' }, { venueId: 'bad' }, { name: null }, { venueName: false }, { sortOrder: -1 },
    { sortOrder: 1.5 }, { sortOrder: 2 ** 53 }, { mappedDays: null }, { mappedDays: [day1, day1] },
    { mappedDays: ['2026-02-29'] },
  ]) assert.throws(() => decode([{ ...option, ...bad }]));
});

test('profile RPC normalizes scopes, omits unchanged fields and decodes explicit nulls', async () => {
  const wire = {
    ...profileInput, profileId: randomUUID(), isDefault: false, accessMode: 'editable', defaultExpiryDays: null,
    notice: { ...profileInput.notice, version: 0 }, description: '', revision: 1, updatedAt: '2026-12-28T00:00:00Z',
  };
  const payloads: Record<string, unknown>[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: manager }, access_token: 'mock' } }, error: null }) },
    rpc(name: string, args: { p_payload: Record<string, unknown> }) {
      assert.equal(name, 'save_customer_portal_profile');
      payloads.push(args.p_payload);
      return {
        setHeader() { return this; },
        abortSignal: async () => ({ data: { profile: { ...args.p_payload, ...wire } }, error: null }),
      };
    },
  } as unknown as SupabaseClient;
  const save = (input: Partial<CustomerPortalSaveProfileInput>) => saveCustomerPortalProfile(
    { client, teamId: team, eventId: event, userId: manager }, { ...profileInput, ...input }, randomUUID(), new AbortController().signal,
  );
  const old: CustomerPortalProfile = await save({});
  assert.ok(!('intakeAllowedEventDays' in old) && !('intakeAllowedHallIds' in old));
  assert.ok(!('intakeAllowedEventDays' in payloads[0]) && !('intakeAllowedHallIds' in payloads[0]));
  const clear = await save({ intakeAllowedEventDays: null, intakeAllowedHallIds: null });
  assert.equal(clear.intakeAllowedHallIds, null);
  assert.equal(clear.intakeAllowedEventDays, null);
  const saved = await save({ intakeAllowedEventDays: selections.allowedEventDays, intakeAllowedHallIds: selections.allowedHallIds });
  assert.deepEqual(saved.intakeAllowedEventDays, [day1, day2]);
  assert.deepEqual(saved.intakeAllowedHallIds, [hallA, hallB]);
  for (const input of [
    { intakeAllowedEventDays: [] }, { intakeAllowedHallIds: [] },
    { intakeAllowedEventDays: ['2026-02-29'] }, { intakeAllowedHallIds: ['bad'] },
  ]) {
    assert.throws(() => decodeProfile({ ...wire, ...input }, 'profile'), /profile/);
    await assert.rejects(save(input));
  }
  assert.equal(payloads.length, 3);
});

// Publish a small two-day event using the production draft and publication RPCs.
describe('Wave K on the full migration chain', () => {
  let db: PGlite;
  type Booth = { id: string; map: string; hall: string; day: string };
  let inside: Booth, wrongDay: Booth, wrongHall: Booth;
  const scalar = async <T>(sql: string, params: unknown[] = []): Promise<T> => {
    const result = await db.query<{ result: T }>(`select ${sql} as result`, params);
    assert.equal(result.rows.length, 1);
    return result.rows[0].result;
  };
  const create = (payload: object = {}) => scalar<{ token: string; intakeLink: CustomerPortalTypedIntakeLinkSummary }>(
    'public.create_customer_portal_intake_link($1,$2,gen_random_uuid(),$3)', [team, event, { ...intake, ...payload }],
  );
  const update = (id: string, revision: number, payload: object) =>
    scalar<{ intakeLink: CustomerPortalTypedIntakeLinkSummary }>(
      'public.update_customer_portal_intake_link($1,$2,gen_random_uuid(),$3,$4,$5)', [team, event, id, revision, payload],
    );
  const claim = (token: string) => scalar<{ token: string; linkId: string; ok: boolean }>(
    'public.customer_portal_intake_claim($1,gen_random_uuid(),$2,null,$3)', [token, 'Buyer-' + randomUUID().slice(0, 8), randomUUID()],
  );
  const snapshot = async (token: string, mode = 'full') =>
    decodePortalSnapshot(await scalar('public.customer_portal_snapshot($1,$2)', [token, mode]));
  const context = (token: string) => scalar<{
    days: string[]; halls: { id: string; day: string; prefixes: string[]; numbering: { format: string } }[]; contextHash: string;
  }>("public.tweet_ai_resolve_context('customer_portal',null,null,null,$1)", [token]);

  before(async () => {
    db = await openFullMigratedDatabase();
    const otherTeam = randomUUID(), otherVenue = randomUUID();
    await db.exec(`
      insert into auth.users(id) values ('${manager}');
      insert into private.platform_super_admins(user_id, note) values ('${manager}', 'Test');
      insert into public.teams(id,name,created_by) values ('${team}','Scope','${manager}'), ('${otherTeam}','Other','${manager}');
      insert into public.team_members(team_id,user_id,role,membership_kind,display_name)
        values ('${team}','${manager}','owner','member','Manager'), ('${otherTeam}','${manager}','owner','member','Manager');
      insert into public.events(team_id,id,name,membership_mode) values ('${team}','${event}','Example','selected');
      insert into public.event_members(team_id,event_id,user_id,role) values ('${team}','${event}','${manager}','owner');
      insert into public.venues(team_id,id,name) values ('${team}','${venue}','Venue'), ('${otherTeam}','${otherVenue}','Other');
      insert into public.halls(team_id,id,venue_id,name) values
        ('${team}','${hallA}','${venue}','West'), ('${team}','${hallB}','${venue}','East'),
        ('${otherTeam}','${otherHall}','${otherVenue}','Other');
      select set_config('request.jwt.claim.sub','${manager}',false);
      select set_config('request.jwt.claims','{"sub":"${manager}","role":"authenticated","is_anonymous":false}',false);
      select public.set_event_days('${team}','${event}',array['${day1}','${day2}']::date[],0);
    `);
    for (const [id, name] of [[hallA, 'West'], [hallB, 'East']]) {
      const draft = randomUUID();
      const file = {
        format: 'stallrun.map-template.v1', name,
        numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
        cells: Array.from({ length: 80 }, (_, i) => ({
          id: 'cell-' + i, prefix: i === 0 ? 'B' : 'A', number: i + 1, split: 'double', splitDirection: 'vertical',
          geometry: { x: (i % 10) / 10, y: Math.floor(i / 10) / 10, width: 0.08, height: 0.08 },
        })),
      };
      await scalar('public.save_map_draft($1,null,$2,0,$3,$4,null,gen_random_uuid())', [
        team, draft, file, { venueId: venue, venueName: 'Venue', hallId: id, hallName: name },
      ]);
      for (const day of [day1, day2]) {
        await scalar('public.apply_activity_map_copy_for_day($1,$2,$3,$4,1,0,gen_random_uuid(),$5)', [team, event, id, draft, day]);
      }
    }
    await db.query(`insert into private.activity_map_hall_orders(team_id,event_id,hall_id,sort_order,updated_by)
      values ($1,$2,$3,0,$4) on conflict (team_id,event_id,hall_id) do update set sort_order=0`, [team, event, hallA, manager]);
    const booth = (id: string, day: string) => scalar<Booth>(`(
      select jsonb_build_object('id', b.id, 'map', m.id, 'hall', m.hall_id, 'day', m.event_day)
      from public.event_booths b join public.event_maps m on b.event_map_id=m.id
      where m.event_id=$1 and m.hall_id=$2 and m.event_day=$3 and b.normalized_booth_code='A-02a'
    )`, [event, id, day]);
    inside = await booth(hallA, day1);
    wrongDay = await booth(hallA, day2);
    wrongHall = await booth(hallB, day1);
    assert.ok(inside && wrongDay && wrongHall);
  });
  after(async () => { await db?.close(); });

  test('AI settings accept tweet autofill on all four slots and enforce routes and version checks', async () => {
    const save = (version: number, overrides: object) => scalar<{ version: number; featureOverrides: object }>(
      `public.platform_admin_update_ai_settings($1,array['agnes','gemini','openai','kimi'],
        array['agnes','gemini','openai','kimi'],array['direct'],'{}','{}',$2)`, [version, overrides],
    );
    let version = await scalar<number>('(select version from private.platform_ai_settings where id=1)');
    for (const modelId of ['agnes', 'gemini', 'openai', 'kimi']) {
      const overrides = { tweet_ai_autofill: {
        modelId, directModel: 'test-model', ...(modelId === 'agnes'
          ? { channelOrder: ['direct'] }
          : { channelOrder: ['tokenrouter', 'direct'], tokenRouterModel: 'test/model' }),
      } };
      const result = await save(version, overrides);
      assert.deepEqual(result.featureOverrides, overrides);
      assert.equal(result.version, ++version);
    }
    await assert.rejects(save(version - 1, {}), { code: 'PT409' });
    for (const invalid of [
      { unknown: { modelId: 'openai' } },
      { tweet_ai_autofill: { modelId: 'agnes', channelOrder: ['tokenrouter'] } },
      { tweet_ai_autofill: { modelId: 'agnes', channelOrder: ['direct', 'tokenrouter'] } },
      { tweet_ai_autofill: { modelId: 'agnes', tokenRouterModel: 'test/model' } },
    ]) {
      assert.equal(await scalar('private.tweet_ai_valid_feature_overrides($1)', [invalid]), false);
      await assert.rejects(save(version, invalid), { code: '22023' });
    }
  });

  test('intake and profile create, partial update, revision conflict, validation and clear', async () => {
    const save = (fields: object, id: string | null = null, revision: number | null = null) =>
      scalar<{ profile: CustomerPortalProfile }>('public.save_customer_portal_profile($1,$2,gen_random_uuid(),$3,$4,$5)',
        [team, event, id, revision, { ...profileInput, ...fields }]);
    const mother = await create(selections);
    const summary = decodeCustomerPortalIntakeLinkSummary(mother.intakeLink, 'intake');
    const { intakeId } = summary;
    assert.deepEqual(summary.allowedEventDays, [day1, day2]);
    assert.deepEqual(summary.allowedHallIds, [hallA, hallB]);
    assert.throws(() => decodeCustomerPortalIntakeLinkSummary({ ...summary, allowedHallIds: [hallA, hallA] }, 'intake'));
    assert.throws(() => decodeCustomerPortalIntakeLinkSummary({ ...summary, allowedEventDays: [] }, 'intake'));
    const { profile } = await save({ intakeAllowedEventDays: selections.allowedEventDays, intakeAllowedHallIds: selections.allowedHallIds });
    assert.deepEqual(decodeProfile(profile, 'profile').intakeAllowedEventDays, [day1, day2]);
    assert.deepEqual(profile.intakeAllowedHallIds, [hallA, hallB]);
    const { profileId } = profile;
    const kept = await update(intakeId, 1, { label: 'Updated' });
    const keptProfile = await save({}, profileId, 1);
    assert.deepEqual(kept.intakeLink.allowedEventDays, [day1, day2]);
    assert.deepEqual(kept.intakeLink.allowedHallIds, [hallA, hallB]);
    assert.deepEqual(keptProfile.profile.intakeAllowedEventDays, [day1, day2]);
    assert.deepEqual(keptProfile.profile.intakeAllowedHallIds, [hallA, hallB]);
    await assert.rejects(update(intakeId, 1, {}), { code: 'PT409' });
    await assert.rejects(save({}, profileId, 1), { code: 'PT409' });
    for (const [key, invalid] of [
      ['EventDays', [[], ['2026-02-29'], ['0000-01-01'], [day1, null], [1], 'invalid', Array(367).fill(day1)]],
      ['HallIds', [[], ['bad'], [hallA, otherHall], [randomUUID()], [hallB, null], Array(201).fill(hallA)]],
    ] as const) {
      for (const value of invalid) {
        await assert.rejects(update(intakeId, 2, { ['allowed' + key]: value }), { code: '22023' });
        await assert.rejects(save({ ['intakeAllowed' + key]: value }, profileId, 2), { code: '22023' });
      }
    }
    const cleared = await update(intakeId, 2, { allowedEventDays: null, allowedHallIds: null });
    const reset = await save({ intakeAllowedEventDays: null, intakeAllowedHallIds: null }, profileId, 2);
    assert.equal(cleared.intakeLink.allowedEventDays, null);
    assert.equal(cleared.intakeLink.allowedHallIds, null);
    assert.equal(reset.profile.intakeAllowedEventDays, null);
    assert.equal(reset.profile.intakeAllowedHallIds, null);
  });

  test('live intake scope locks existing tasks and controls catalogs, dictionaries, uploads and writes', async () => {
    const { token: mother, intakeLink } = await create();
    const { intakeId } = intakeLink;
    const { token, linkId, ok } = await claim(mother);
    assert.equal(ok, true);
    const original = await snapshot(token);
    assert.equal(original.portal.allowedEventDays, null);
    assert.equal(original.portal.allowedHalls, null);
    assert.equal(original.catalog?.halls.length, 4);
    const add = (booth: Booth) => scalar<{ taskIds: string[] }>(
      'public.customer_portal_add_demand($1,gen_random_uuid(),$2)',
      [token, { boothId: booth.id, items: [{ taskId: randomUUID(), name: 'Book', quantity: 1 }] }],
    );
    const fill = (booth: Booth) => scalar('public.customer_portal_fill_booth_metadata($1,gen_random_uuid(),$2)',
      [token, { boothId: booth.id, boothName: 'Circle' }]);
    const upload = (mode: string, boothId: string | null, taskId: string | null = null) =>
      scalar(`private.customer_portal_check_upload_scope(
        (select l from private.customer_portal_links l where l.id=$1),'draft',$2,$3,$4,true)`, [linkId, mode, taskId, boothId]);
    const dictionary = (ids: string[]) => scalar<{ mapId: string }[]>(
      'public.customer_portal_map_booth_dictionary($1,$2::uuid[])', [token, ids],
    );
    const existing = [(await add(wrongDay)).taskIds[0], (await add(wrongHall)).taskIds[0]];
    assert.ok((await snapshot(token)).tasks.every(t => !t.locked));
    await update(intakeId, 1, scope);
    const listing = decodeLinksResponse(await scalar('public.list_customer_portal_links($1,$2)', [team, event]), event);
    assert.equal(listing.supportsIntakeScope, true);
    assert.deepEqual(listing.eventHalls, [
      { ...hall, venueId: venue, sortOrder: 0, mappedDays: [day1, day2] },
      { ...hall, id: hallB, name: 'East', venueId: venue, sortOrder: 1, mappedDays: [day1, day2] },
    ]);
    const summary = listing.intakeLinks?.find(i => i.intakeId === intakeId);
    assert.deepEqual(summary?.allowedEventDays, [day1]);
    assert.deepEqual(summary?.allowedHallIds, [hallA]);

    await db.exec(`set role anon; select set_config('request.jwt.claim.sub','',false),
      set_config('request.jwt.claims','{"role":"anon"}',false)`);
    try {
      const preview = decodeIntakeSnapshot(await scalar('public.customer_portal_intake_snapshot($1,$2)', [mother, randomUUID()]));
      assert.deepEqual(preview.allowedEventDays, [day1]);
      assert.deepEqual(preview.allowedHalls, [hall]);
      for (const mode of ['full', 'sparse']) {
        const result = await snapshot(token, mode);
        assert.equal(result.portal.linkId, linkId);
        assert.deepEqual(result.portal.days, [day1]);
        assert.deepEqual(result.portal.allowedEventDays, [day1]);
        assert.deepEqual(result.portal.allowedHalls, [hall]);
        assert.deepEqual(result.catalog?.days, [day1]);
        assert.deepEqual(result.catalog?.halls.map(h => [h.day, h.id, h.mapId]), [[day1, hallA, inside.map]]);
        assert.deepEqual(result.tasks.map(t => t.taskId).sort(), [...existing].sort());
        for (const task of result.tasks) {
          assert.equal(task.locked, true);
          assert.equal(task.priorityLocked, true);
          assert.equal(task.lockReason, 'out_of_portal_scope');
        }
      }
      assert.deepEqual((await dictionary([inside.map])).map(m => m.mapId), [inside.map]);
      for (const [i, booth] of [wrongDay, wrongHall].entries()) {
        await assert.rejects(dictionary([inside.map, booth.map]), { code: '42501' });
        await assert.rejects(add(booth), { code: '23514' });
        await assert.rejects(fill(booth), { code: '23514' });
        const task = { taskId: existing[i], expectedVersion: '1' };
        await assert.rejects(scalar('public.customer_portal_edit_task($1,gen_random_uuid(),$2)',
          [token, { ...task, quantityRequested: 2 }]), { code: '23514' });
        await assert.rejects(scalar('public.customer_portal_remove_task($1,gen_random_uuid(),$2)',
          [token, task]), { code: '23514' });
        await assert.rejects(scalar('public.customer_portal_update_booth_priority($1,gen_random_uuid(),$2)',
          [token, { eventBoothId: booth.id, eventDay: booth.day, priority: 'normal' }]), { code: '23514' });
      }
      await fill(inside);
      const { taskIds } = await add(inside);
      const added = (await snapshot(token)).tasks.find(t => t.taskId === taskIds[0]);
      assert.equal(added?.locked, false);
      assert.equal(added?.boothName, 'Circle');
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub','${manager}',false),
        set_config('request.jwt.claims','{"sub":"${manager}","role":"authenticated","is_anonymous":false}',false)`);
    }

    for (const [i, booth] of [wrongDay, wrongHall].entries()) {
      await assert.rejects(upload('add', booth.id), { code: '23514' });
      await assert.rejects(upload('catalog', booth.id), { code: '23514' });
      await assert.rejects(upload('edit', null, existing[i]), { code: '23514' });
    }
    await upload('add', inside.id);
    await upload('add', null);
    const filtered = await scalar<{ days: string[]; halls: { id: string }[] }>(
      'private.customer_portal_catalog_mode($1,$2,$3,true,false,$4,$5)',
      [team, event, JSON.stringify([null, day1, day2]), [day1], [hallA]],
    );
    assert.deepEqual(filtered.days, [day1]);
    assert.deepEqual(filtered.halls.map(h => h.id), [hallA]);
    await update(intakeId, 2, { allowedEventDays: ['2099-12-31'] });
    const empty = await snapshot(token, 'sparse');
    assert.deepEqual(empty.portal.days, []);
    assert.deepEqual(empty.catalog?.days, []);
    assert.deepEqual(empty.catalog?.halls, []);
    await assert.rejects(upload('add', null), { code: '23514' });
    await update(intakeId, 3, { allowedEventDays: null, allowedHallIds: null });
    const restored = await snapshot(token);
    assert.equal(restored.catalog?.halls.length, 4);
    assert.equal(restored.tasks.length, 3);
    assert.ok(restored.tasks.every(t => !t.locked));
  });

  test('AI context seeks current prefixes, varies the hash by scope and limits lookup to live links', async () => {
    const definition = await scalar<string>(
      "pg_get_functiondef('public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text)'::regprocedure)",
    );
    assert.doesNotMatch(definition, /template_snapshot\s*->\s*'units'/i);
    assert.match(definition, /with recursive prefix_scan/i);
    assert.match(definition, /b\.unit_prefix > ps\.unit_prefix/);
    assert.match(definition, /m\.numbering_rules/);
    const { token: mother, intakeLink } = await create();
    const { token, linkId } = await claim(mother);
    // Catch a sequential map-existence probe even if the recursive scan itself uses the index.
    const reads = () => scalar<number>(`(select (seq_tup_read + idx_tup_fetch)::integer
      from pg_stat_xact_user_tables where relid = 'public.event_booths'::regclass)`);
    await db.exec('begin; analyze public.event_booths, public.event_maps');
    let initial: Awaited<ReturnType<typeof context>>;
    try {
      const start = await reads();
      initial = await context(token);
      const count = await reads() - start;
      assert.ok(count < 80, 'AI context read ' + count + ' booth rows for just eight prefixes');
    } finally {
      await db.exec('rollback');
    }
    assert.deepEqual(initial.days, [day1, day2]);
    assert.equal(initial.halls.length, 4);
    for (const h of initial.halls) {
      assert.deepEqual(h.prefixes, ['A', 'B']);
      assert.equal(h.numbering.format, 'hyphenated');
    }
    const match = (booth: Booth, id = linkId) => scalar<{ matched: boolean; boothId: string | null; candidates: unknown[] }>(
      "public.tweet_ai_match_booth($1,$2,$3,$4,'A-02a','customer_portal',null,null,$5)",
      [team, event, booth.hall, booth.day, id],
    );
    assert.equal((await match(wrongDay)).boothId, wrongDay.id);
    await update(intakeLink.intakeId, 1, selections);
    const sameMaps = await context(token);
    assert.deepEqual(sameMaps.halls, initial.halls);
    assert.deepEqual(sameMaps.days, initial.days);
    assert.notEqual(sameMaps.contextHash, initial.contextHash);
    await update(intakeLink.intakeId, 2, scope);
    const limited = await context(token);
    assert.deepEqual(limited.days, [day1]);
    assert.deepEqual(limited.halls.map(h => [h.day, h.id, h.prefixes]), [[day1, hallA, ['A', 'B']]]);
    assert.notEqual(limited.contextHash, sameMaps.contextHash);
    assert.equal((await match(inside)).boothId, inside.id);
    for (const miss of [await match(wrongDay), await match(wrongHall), await match(inside, randomUUID())]) {
      assert.equal(miss.matched, false);
      assert.equal(miss.boothId, null);
      assert.deepEqual(miss.candidates, []);
    }
    await db.query("update private.customer_portal_links set expires_at=now()-interval '1 hour' where id=$1", [linkId]);
    assert.equal((await match(inside)).matched, false);
    await db.query(`update private.customer_portal_links set expires_at=null, revoked_at=now(),
      revoked_by=$2, token_ciphertext=null where id=$1`, [linkId, manager]);
    assert.equal((await match(inside)).matched, false);
  });

  test('archived halls and venues cannot be selected and an archived-only scope stays closed', async () => {
    const archivedVenue = randomUUID(), archivedHall = randomUUID(), venueHall = randomUUID();
    await db.exec(`
      insert into public.venues(team_id,id,name) values ('${team}','${archivedVenue}','Former venue');
      insert into public.halls(team_id,id,venue_id,name) values
        ('${team}','${archivedHall}','${venue}','Former hall'), ('${team}','${venueHall}','${archivedVenue}','Former room');
    `);
    const { token: mother } = await create({ allowedHallIds: [archivedHall, venueHall] });
    const { token } = await claim(mother);
    await db.exec(`
      update public.halls set archived_at=now() where id='${archivedHall}';
      update public.venues set archived_at=now() where id='${archivedVenue}';
    `);
    for (const id of [archivedHall, venueHall]) {
      await assert.rejects(create({ allowedHallIds: [hallA, id] }), { code: '22023' });
    }
    const result = await snapshot(token);
    assert.deepEqual(result.portal.allowedHalls, []);
    assert.deepEqual(result.portal.days, [day1, day2]);
    assert.deepEqual(result.catalog?.halls, []);
    assert.equal(result.catalog?.canAdd, false);
  });

  test('no scheduled days never turns a day restriction into an undated grant', async () => {
    const undated = randomUUID();
    await db.exec(`
      insert into public.events(team_id,id,name,membership_mode) values ('${team}','${undated}','Undated','selected');
      insert into public.event_members(team_id,event_id,user_id,role) values ('${team}','${undated}','${manager}','owner');
    `);
    const { token: mother, intakeLink } = await scalar<{ token: string; intakeLink: CustomerPortalTypedIntakeLinkSummary }>(
      'public.create_customer_portal_intake_link($1,$2,gen_random_uuid(),$3)', [team, undated, intake],
    );
    const { token, linkId } = await claim(mother);
    const upload = () => scalar(`private.customer_portal_check_upload_scope(
      (select l from private.customer_portal_links l where l.id=$1),'draft','add',null,null,true)`, [linkId]);
    assert.deepEqual((await snapshot(token)).catalog?.days, [null]);
    await upload();
    await scalar('public.update_customer_portal_intake_link($1,$2,gen_random_uuid(),$3,1,$4)',
      [team, undated, intakeLink.intakeId, { allowedEventDays: [day1] }]);
    assert.deepEqual((await snapshot(token)).catalog?.days, []);
    await assert.rejects(upload(), { code: '23514' });
    assert.equal(await scalar('private.customer_portal_location_in_scope($1,null,null,$2)', [[day1], hallA]), false);
    assert.equal(await scalar('private.customer_portal_location_in_scope(null,$1,$2,null)', [[hallA], day1]), false);
  });

  test('scope helpers are private, AI is service-only and old positional calls use trailing defaults', async () => {
    const hasAccess = (role: string, signature: string) =>
      scalar<boolean>("has_function_privilege($1::name,$2::text,'execute')", [role, signature]);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const signature of [
        'private.customer_portal_parse_scope_days(jsonb)', 'private.customer_portal_parse_scope_hall_ids(uuid,jsonb)',
        'private.customer_portal_effective_scope(private.customer_portal_links)',
        'private.customer_portal_location_in_scope(date[],uuid[],date,uuid)',
        'private.customer_portal_scope_days_json(date[])', 'private.customer_portal_scope_halls_json(uuid,uuid[])',
        'private.customer_portal_catalog_mode(uuid,uuid,jsonb,boolean,boolean,date[],uuid[])',
        'private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid,date[],uuid[])',
      ]) assert.equal(await hasAccess(role, signature), false, role + ' ' + signature);
      for (const signature of [
        'public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)',
        'public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text)',
      ]) assert.equal(await hasAccess(role, signature), role === 'service_role');
    }
    assert.equal(await scalar(`public.tweet_ai_match_booth($1,$2,$3,$4,'A-02a','member',$5,null)->>'boothId'`,
      [team, event, hallA, day1, manager]), inside.id);
    assert.equal(await scalar(`public.ai_copilot_lookup_booth($1,$2,$3,'West','A-02a',null)#>>'{match,boothId}'`,
      [team, event, day1]), inside.id);
  });
});
