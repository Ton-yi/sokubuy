import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import { groupAppliedActivityMapTemplates, loadAppliedActivityMapTemplates, removeAppliedActivityMapTemplate, updateAppliedActivityMapTemplates } from '../src/lib/activity-map-template-selection.ts';
import type { CloudMapDraft, CloudMapScope } from '../src/lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices, applyMapTemplateRevision, applySavedActivityMap, assignMapTemplateHall, attachEventMapHall, cancelMapTemplateApplication, decodeEventMapConfigurationRow, deleteTeamMapAsset, loadEventDays,
  loadEventMapConfiguration, loadMapAssetCapabilities, loadMapCatalog, loadMapHalls, saveEventDays, saveMapHall, saveMapVenue } from '../src/lib/map-management.ts';

const user = '10000000-0000-4000-8000-000000000001';
const team = '10000000-0000-4000-8000-000000000002';
const event = '10000000-0000-4000-8000-000000000003';
const venue = '10000000-0000-4000-8000-000000000004';
const hall = '10000000-0000-4000-8000-000000000005';
const template = '10000000-0000-4000-8000-000000000006';
const draft = '10000000-0000-4000-8000-000000000007';
const operation = '10000000-0000-4000-8000-000000000008';
const eventMap = '10000000-0000-4000-8000-000000000009';
const other = '20000000-0000-4000-8000-000000000001';
const now = '2026-11-10T01:00:00.000Z';
const firstDay = '2026-11-13';
const laterDay = '2026-11-16';
const scope: CloudMapScope = { userId: user, teamId: team, localScope: 'team:templates' };
const activityScope: CloudMapScope = { ...scope, eventId: event, localScope: 'team:activity' };
const metadata = { team_id: team, revision: 1, created_by: null, saved_by: null, created_at: now, updated_at: now };
const venueRow = { ...metadata, id: venue, name: '東京ビッグサイト', address: null, description: null };
const hallRow = { ...metadata, id: hall, venue_id: venue, name: '東１２３' };
const capabilities = { canReadTemplates: true, canEditTemplates: true, canManageCatalogue: true,
  canReadActivity: true, canEditActivity: false, canPublishActivity: false };

const sharedTemplate: CloudMapDraft = { id: template, revision: 5, scope: scope.localScope, savedAt: now, teamId: team,
  file: { format: MAP_TEMPLATE_FILE_FORMAT, name: '待归档模板', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] },
  location: { venueId: other, venueName: '旧文字', hallId: other, hallName: '東１２３' } };

function configuration(applied = false, day: unknown = null) {
  return { team_id: team, event_id: event, venue_id: venue, venue_name: venueRow.name, hall_id: hall, hall_name: hallRow.name,
    event_day: day,
    configuration_revision: applied ? 2 : 1, draft_id: applied ? draft : null, draft_revision: applied ? 1 : null, draft_name: applied ? '活动独立草稿' : null,
    source_template_id: applied ? template : null, source_template_revision: applied ? 5 : null, source_template_name: applied ? '共享模板' : null,
    source_applied_at: applied ? now : null, published_map_id: null, updated_at: now, updated_by: user,
    draft: applied ? { id: draft, team_id: team, event_id: event, revision: 1, file: { format: MAP_TEMPLATE_FILE_FORMAT,
      name: '活动独立草稿', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] },
      location: { venueId: venue, venueName: venueRow.name, hallId: hall, hallName: hallRow.name },
      venue_id: venue, hall_id: hall, image_hash: null, image_path: null, created_by: other, saved_by: user, created_at: now, saved_at: now,
      source_template_id: template, source_template_revision: 5, source_applied_at: now } : null };
}

function detachedDraftRow(revision = 1) {
  return {
    id: draft, team_id: team, event_id: event, revision, file: { format: MAP_TEMPLATE_FILE_FORMAT,
      name: '活动独立模板', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] },
    location: { venueId: venue, venueName: venueRow.name, hallId: hall, hallName: hallRow.name },
    venue_id: venue, hall_id: hall, image_hash: null, image_path: null, created_by: user, saved_by: user, created_at: now, saved_at: now,
    source_template_id: null, source_template_revision: null, source_applied_at: null,
  };
}

function liveConfiguration(day: unknown = null, detached = true, revision = 2, publishedDraftRevision: number | null = 1) {
  if (detached) {
    return {
      team_id: team, event_id: event, venue_id: venue, venue_name: venueRow.name, hall_id: hall, hall_name: hallRow.name,
      event_day: day, configuration_revision: revision,
      draft_id: draft, draft_revision: publishedDraftRevision ?? 1, draft_name: '活动独立模板',
      source_template_id: null, source_template_revision: null, source_template_name: null, source_applied_at: null,
      published_map_id: eventMap, published_draft_revision: publishedDraftRevision, updated_at: now, updated_by: user,
      draft: detachedDraftRow(publishedDraftRevision ?? 1),
      booth_count: 4, map_revision: '12',
    };
  }
  const source = configuration(true, day);
  return { ...configuration(false, day), published_map_id: eventMap, published_draft_revision: null, configuration_revision: revision,
    source_template_id: source.source_template_id, source_template_revision: source.source_template_revision,
    source_template_name: source.source_template_name, source_applied_at: source.source_applied_at,
    booth_count: 4, map_revision: '12' };
}

type Params = Record<string, unknown>;
type Response = { data: unknown; error: { code?: string } | null; count?: number };
function fixture(reply?: (name: string, args: Params) => Response | undefined) {
  const state = { userId: user, token: 'owner-token', authCalls: 0, beforeAuth: undefined as ((call: number) => Promise<void> | void) | undefined,
    beforeResponse: undefined as (() => Promise<void> | void) | undefined };
  const calls: { name: string; args: Params; headers: Record<string, string> }[] = [];
  function query(name: string, args: Params) {
    const call = { name, args: structuredClone(args), headers: {} as Record<string, string> };
    calls.push(call);
    let first = 0, last = 499;
    const builder = {
      select: () => builder, eq: () => builder, is: () => builder, order: () => builder, abortSignal: () => builder,
      range(from: number, to: number) { first = from; last = to; return builder; },
      setHeader(key: string, value: string) { call.headers[key.toLowerCase()] = value; return builder; },
      async then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
        try {
          await state.beforeResponse?.();
          const response = reply?.(name, call.args) ?? { data: name === 'venues' ? [venueRow] : name === 'list_map_halls' ? [hallRow] :
            name === 'list_event_map_configuration_for_days' ? [configuration()] : name === 'get_map_asset_capabilities' ? capabilities :
            name === 'attach_event_map_hall_for_day' ? configuration(false, args.p_event_day) :
            name === 'apply_activity_map_copy_for_day' || name === 'apply_activity_map_for_day' ? liveConfiguration(args.p_event_day, true,
              Math.max(1, Number(args.p_expected_configuration_revision)) + 1) :
            name === 'save_map_venue' ? { ...venueRow, revision: Number(args.p_expected_revision) + 1, name: args.p_name } :
            { ...hallRow, revision: Number(args.p_expected_revision) + 1, name: args.p_name }, error: null };
          return resolve(Array.isArray(response.data) ? { ...response, count: response.count ?? response.data.length, data: response.data.slice(first, last + 1) } : response);
        } catch (error) { return reject(error); }
      },
    };
    return builder;
  }
  const client = {
    auth: { async getSession() {
      const session = { user: { id: state.userId, is_anonymous: false }, access_token: state.token };
      await state.beforeAuth?.(++state.authCalls);
      return { data: { session }, error: null };
    } },
    rpc: (name: string, args: Params) => query(name, args),
    from: (name: string) => query(name, {}),
  } as unknown as SupabaseClient;
  return { client, state, calls };
}

test('cloud catalogue aggregates stable IDs and accepts null authors on migrated catalogue entries', async () => {
  const { client, calls } = fixture();
  const result = await loadMapCatalog(client, scope);
  assert.equal(result.venues[0].id, venue);
  assert.equal(result.venues[0].revision, 1);
  assert.equal(result.halls[0].venue_id, venue);
  assert.equal(result.halls[0].created_by, null);
  assert.ok(calls.every(call => call.headers.authorization === 'Bearer owner-token'));
  assert.equal(calls.find(call => call.name === 'list_map_halls')?.args.p_team_id, team);
});

test('activity template choices use cloud hall IDs, separating unassigned legacy labels and excluding local-only drafts', () => {
  const matching = { ...sharedTemplate, hallId: hall };
  const anotherHall = { ...sharedTemplate, id: other, hallId: other };
  const unassigned = { ...sharedTemplate, id: draft };
  const local = { ...sharedTemplate, id: operation, hallId: hall, localOnly: true };
  const activity = { ...sharedTemplate, id: user, hallId: hall, eventId: event };
  const pending = { ...sharedTemplate, id: venue, revision: 0 };
  const choices = activityMapTemplateChoices([matching, anotherHall, unassigned, local, activity, pending], [{ id: hall }, { id: other }], hall);
  assert.deepEqual(choices.matching, [matching]);
  assert.deepEqual(choices.unassigned, [unassigned]);
  assert.equal(choices.matching[0].id, template);
  assert.equal(choices.unassigned[0].location?.hallName, '東１２３');
});

test('applied template tabs group exact used revisions by template and prefer the selected day', async () => {
  const rowTemplate = { id: template, team_id: team, event_id: null, revision: 5, file: sharedTemplate.file,
    location: { venueId: venue, venueName: venueRow.name, hallId: hall, hallName: hallRow.name },
    venue_id: venue, hall_id: hall, image_hash: null, image_path: null, created_by: other, saved_by: user, created_at: now, saved_at: now,
    source_template_id: null, source_template_revision: null, source_applied_at: null };
  const rows = [{ event_day: firstDay, hall_id: hall, template: rowTemplate, published: false },
    { event_day: laterDay, hall_id: hall, template: { ...rowTemplate, revision: 6 }, published: true }];
  const { client, calls } = fixture(() => ({ data: rows, error: null }));
  const uses = await loadAppliedActivityMapTemplates(client, activityScope);
  assert.deepEqual(calls[0].args, { p_team_id: team, p_event_id: event });
  assert.equal(groupAppliedActivityMapTemplates(uses, other, firstDay).length, 0);
  const [first, ...duplicate] = groupAppliedActivityMapTemplates(uses, hall, firstDay);
  assert.equal(duplicate.length, 0);
  assert.equal(first.template.revision, 5);
  assert.deepEqual(first.uses.map(use => [use.eventDay, use.published]), [[firstDay, false], [laterDay, true]]);
  assert.equal(groupAppliedActivityMapTemplates(uses, hall, laterDay)[0].template.revision, 6);
  const cancelled = updateAppliedActivityMapTemplates(uses, hall, firstDay);
  assert.deepEqual(cancelled, [uses[1]]);
  assert.deepEqual(updateAppliedActivityMapTemplates(cancelled, hall, firstDay, uses[0]), [uses[1], uses[0]]);
  assert.equal(groupAppliedActivityMapTemplates(cancelled, hall, firstDay)[0].template.revision, 6);
  const duplicateRows = fixture(() => ({ data: [rows[0], rows[0]], error: null }));
  await assert.rejects(loadAppliedActivityMapTemplates(duplicateRows.client, activityScope), /已套用模板暂时无法读取/);
});

test('applied activity map templates accept both independent activity drafts and legacy team snapshots', async () => {
  const activityRow = { event_day: firstDay, hall_id: hall, template: detachedDraftRow(2), published: true };
  const legacyTeamRow = {
    event_day: laterDay, hall_id: hall, published: true,
    template: {
      id: template, team_id: team, event_id: null, revision: 5, file: sharedTemplate.file,
      location: { venueId: venue, venueName: venueRow.name, hallId: hall, hallName: hallRow.name },
      venue_id: venue, hall_id: hall, image_hash: null, image_path: null, created_by: other, saved_by: user, created_at: now, saved_at: now,
      source_template_id: null, source_template_revision: null, source_applied_at: null,
    },
  };
  const { client } = fixture(() => ({ data: [activityRow, legacyTeamRow], error: null }));
  const uses = await loadAppliedActivityMapTemplates(client, activityScope);
  assert.equal(uses.length, 2);
  assert.equal(uses[0].template.id, draft);
  assert.equal(uses[0].template.eventId, event);
  assert.equal(uses[0].template.revision, 2);
  assert.equal(uses[1].template.id, template);
  assert.equal(uses[1].template.eventId, null);

  const foreignEvent = fixture(() => ({ data: [{ ...activityRow, template: { ...detachedDraftRow(1), event_id: other } }], error: null }));
  await assert.rejects(loadAppliedActivityMapTemplates(foreignEvent.client, activityScope), /已套用模板暂时无法读取/);
});

test('activity template removal verifies the exact cleared date and hall revisions', async () => {
  const expectedDrafts = [
    { hallId: hall, eventDay: firstDay, draftId: draft, configurationRevision: 2 },
    { hallId: hall, eventDay: laterDay, draftId: other, configurationRevision: 5 },
  ];
  const cleared = [{ ...configuration(false, firstDay), configuration_revision: 3 }, { ...configuration(false, laterDay), configuration_revision: 6 }];
  const request = { templateId: template, operationId: operation, expectedDrafts };
  const { client, calls } = fixture(() => ({ data: { templateId: template, configurations: cleared }, error: null }));
  const result = await removeAppliedActivityMapTemplate(client, activityScope, request);
  assert.deepEqual(result.configurations.map(row => [row.eventDay, row.configurationRevision]), [[firstDay, 3], [laterDay, 6]]);
  assert.equal(calls[0].name, 'remove_applied_activity_map_template');
  assert.deepEqual(calls[0].args, { p_team_id: team, p_event_id: event, p_template_id: template,
    p_operation_id: operation, p_expected_drafts: expectedDrafts });

  const missing = fixture(() => ({ data: { templateId: template, configurations: [cleared[0]] }, error: null }));
  await assert.rejects(removeAppliedActivityMapTemplate(missing.client, activityScope, request), /移除结果无法核对/);
  const published = fixture(() => ({ data: null, error: { code: '23505' } }));
  await assert.rejects(removeAppliedActivityMapTemplate(published.client, activityScope, request), /仍用于本活动的地图/);
});

test('explicit archiving saves the exact shared template revision to the selected cloud hall', async () => {
  const source = { ...sharedTemplate, imageHash: 'a'.repeat(64), imagePath: `${other}/${team}/template/${'a'.repeat(64)}`,
    file: { ...sharedTemplate.file, background: { name: '原创建者底图', width: 1200, height: 800, opacity: .5 } } };
  const { client, calls } = fixture((name, args) => name === 'save_map_draft' ? { data: { id: template, team_id: team, event_id: null,
    revision: Number(args.p_expected_revision) + 1, file: args.p_file, location: args.p_location, venue_id: venue, hall_id: hall,
    image_hash: args.p_image_hash, image_path: args.p_image_path, created_by: other, saved_by: user, created_at: now, saved_at: now,
    source_template_id: null, source_template_revision: null, source_applied_at: null }, error: null } : undefined);
  const result = await assignMapTemplateHall(client, scope, source, hallRow, venueRow, operation);
  assert.equal(result.hallId, hall);
  assert.equal(result.revision, 6);
  assert.equal(result.createdBy, other);
  assert.deepEqual(result.file, source.file);
  assert.equal(result.imagePath, source.imagePath);
  assert.equal(calls[0].args.p_image_hash, source.imageHash);
  assert.equal(calls[0].args.p_image_path, source.imagePath);
  assert.deepEqual(calls[0].args.p_location, { venueId: venue, venueName: venueRow.name, hallId: hall, hallName: hallRow.name });
  assert.equal(calls[0].args.p_expected_revision, 5);
  assert.equal(calls[0].args.p_operation_id, operation);
  assert.equal(calls[0].args.p_event_id, null);
  assert.equal(calls[0].headers.authorization, 'Bearer owner-token');
});

test('archiving does not silently move an assigned template, cross teams, or bypass concurrent revisions', async () => {
  for (const source of [{ ...sharedTemplate, hallId: other }, { ...sharedTemplate, teamId: other }, { ...sharedTemplate, eventId: event }, { ...sharedTemplate, localOnly: true }]) {
    const { client, calls } = fixture();
    await assert.rejects(assignMapTemplateHall(client, scope, source, hallRow, venueRow, operation), /未分配/);
    assert.equal(calls.length, 0);
  }
  const { client } = fixture(() => ({ data: null, error: { code: 'PT409' } }));
  await assert.rejects(assignMapTemplateHall(client, scope, sharedTemplate, hallRow, venueRow, operation), /另一页面或设备/);
});

test('hall listing rejects cross-team, cross-venue and duplicate directory rows', async () => {
  for (const data of [[{ ...hallRow, team_id: other }], [{ ...hallRow, venue_id: other }], [hallRow, hallRow]]) {
    const { client } = fixture(() => ({ data, error: null }));
    await assert.rejects(loadMapHalls(client, scope, venue));
  }
  const { client } = fixture(name => name === 'venues' ? { data: [], error: null } : undefined);
  await assert.rejects(loadMapCatalog(client, scope), /目录不一致/);
});

test('capabilities are a strict server boolean view rather than inferred membership privileges', async () => {
  const { client, calls } = fixture();
  assert.deepEqual(await loadMapAssetCapabilities(client, activityScope), capabilities);
  assert.deepEqual(calls[0].args, { p_team_id: team, p_event_id: event });
  const malformed = fixture(() => ({ data: { ...capabilities, canEditActivity: 'true' }, error: null }));
  await assert.rejects(loadMapAssetCapabilities(malformed.client, scope), /权限/);
});

test('hall create and rename send stable operation IDs and exact expected revisions', async () => {
  const { client, calls } = fixture();
  const input = { id: hall, venueId: venue, name: '  東４５６  ', expectedRevision: 0, operationId: operation };
  const created = await saveMapHall(client, scope, input);
  assert.equal(created.revision, 1);
  assert.equal(created.name, '東４５６');
  assert.deepEqual(calls[0].args, { p_team_id: team, p_venue_id: venue, p_hall_id: hall,
    p_expected_revision: 0, p_name: '東４５６', p_operation_id: operation });
  assert.equal((await saveMapHall(client, scope, { ...input, expectedRevision: 1 })).revision, 2);
  const conflict = fixture(() => ({ data: null, error: { code: 'PT409' } }));
  await assert.rejects(saveMapHall(conflict.client, scope, input), /其他页面更新/);
});

test('venue saving validates the response identity and expected version', async () => {
  const input = { id: venue, name: venueRow.name, address: '', description: '', expectedRevision: 2, operationId: operation };
  const { client, calls } = fixture();
  assert.equal((await saveMapVenue(client, scope, input)).revision, 3);
  assert.equal(calls[0].args.p_operation_id, operation);
  assert.equal(calls[0].args.p_address, '');
  for (const invalid of [{ ...venueRow, id: other, revision: 3 }, { ...venueRow, revision: 2 }]) {
    const mismatch = fixture(() => ({ data: invalid, error: null }));
    await assert.rejects(saveMapVenue(mismatch.client, scope, input), /版本无法核对/);
  }
});

test('team catalogue deletion validates identity, dependencies, and team-only scope', async () => {
  const input = { kind: 'hall' as const, id: hall, expectedRevision: 2, operationId: operation };
  const success = fixture(() => ({ data: { kind: 'hall', id: hall, removed: true }, error: null }));
  await deleteTeamMapAsset(success.client, scope, input);
  assert.deepEqual(success.calls[0].args, { p_team_id: team, p_kind: 'hall', p_asset_id: hall,
    p_expected_revision: 2, p_operation_id: operation });
  await assert.rejects(deleteTeamMapAsset(success.client, activityScope, input), /当前团队/);
  assert.equal(success.calls.length, 1);

  const blocked = fixture(() => ({ data: { kind: 'hall', id: hall, removed: false, reason: 'hall_used_by_activity' }, error: null }));
  await assert.rejects(deleteTeamMapAsset(blocked.client, scope, input), /进行中的活动/);
  const wrongAsset = fixture(() => ({ data: { kind: 'hall', id: other, removed: true }, error: null }));
  await assert.rejects(deleteTeamMapAsset(wrongAsset.client, scope, input), /无法核对删除结果/);
});

test('activity configuration decodes an independent draft with stable shared template provenance', async () => {
  const { client } = fixture(name => name === 'list_event_map_configuration_for_days' ? { data: [configuration(true)], error: null } : undefined);
  const [result] = await loadEventMapConfiguration(client, activityScope);
  assert.equal(result.hall.id, hall);
  assert.equal(result.venue.id, venue);
  assert.equal(result.draft?.id, draft);
  assert.notEqual(result.draft?.id, result.source?.templateId);
  assert.equal(result.draft?.createdBy, other);
  assert.equal(result.draft?.scope, activityScope.localScope);
  assert.equal(result.source?.templateRevision, 5);
  assert.equal(result.source?.templateName, '共享模板');
  assert.equal(result.configurationRevision, 2);
  assert.equal(result.eventDay, null);
});

test('activity calendars preserve nonconsecutive dates and send the expected revision', async () => {
  const { client, calls } = fixture(name => name === 'get_event_days' ? { data: { days: [laterDay, firstDay], revision: '3' }, error: null } :
    name === 'set_event_days' ? { data: { days: [firstDay, laterDay], revision: '4' }, error: null } : undefined);
  assert.deepEqual(await loadEventDays(client, activityScope), { days: [firstDay, laterDay], revision: '3' });
  assert.deepEqual(await saveEventDays(client, activityScope, [firstDay, laterDay], '3'), { days: [firstDay, laterDay], revision: '4' });
  assert.deepEqual(calls[1].args, { p_team_id: team, p_event_id: event, p_days: [firstDay, laterDay], p_expected_revision: '3' });
  await assert.rejects(saveEventDays(client, activityScope, [firstDay, firstDay], '4'), /不重复/);
  await assert.rejects(saveEventDays(client, activityScope, ['2026-02-30'], '4'), /有效/);
  assert.equal(calls.length, 2);
});

test('the same hall can be configured on different dates, and repeated rows on one date are rejected', async () => {
  const published = { ...configuration(false, firstDay), published_map_id: other };
  const later = configuration(true, laterDay);
  const { client } = fixture(() => ({ data: [published, later], error: null }));
  const rows = await loadEventMapConfiguration(client, activityScope);
  assert.deepEqual(rows.map(row => [row.hall.id, row.eventDay, row.publishedMapId, row.draft?.id]), [
    [hall, firstDay, other, undefined], [hall, laterDay, undefined, draft],
  ]);
  const duplicate = fixture(() => ({ data: [published, { ...later, event_day: firstDay }], error: null }));
  await assert.rejects(loadEventMapConfiguration(duplicate.client, activityScope), /同一天/);
});

test('configuration decoding rejects wrong scopes, inconsistent draft references and source versions', () => {
  const applied = configuration(true);
  for (const invalid of [{ ...applied, team_id: other }, { ...applied, event_id: other }, { ...applied, draft_id: other },
    { ...applied, draft_revision: 2 }, { ...applied, source_template_revision: 6 }, { ...applied, source_applied_at: null },
    { ...applied, event_day: '2026-02-30' }]) {
    assert.throws(() => decodeEventMapConfigurationRow(invalid, activityScope));
  }
});

test('applying a saved template copies and detaches an independent activity draft alongside the live map', async () => {
  const { client, calls } = fixture();
  const attached = await attachEventMapHall(client, activityScope, { hallId: hall, eventDay: laterDay, operationId: operation });
  assert.equal(attached.configurationRevision, 1);
  assert.equal(attached.eventDay, laterDay);
  assert.equal(attached.draft, undefined);
  const applied = await applyMapTemplateRevision(client, activityScope, { hallId: hall, templateId: template, eventDay: laterDay,
    templateRevision: 5, expectedConfigurationRevision: 1, operationId: operation });
  assert.equal(applied.draft?.id, draft);
  assert.equal(applied.draft?.eventId, event);
  assert.equal(applied.draft?.revision, 1);
  assert.equal(applied.draft?.source, undefined);
  assert.equal(applied.source, undefined);
  assert.equal(applied.publishedMapId, eventMap);
  assert.equal(applied.publishedDraftRevision, 1);
  assert.equal(applied.configurationRevision, 2);
  assert.equal(applied.eventDay, laterDay);
  assert.deepEqual(calls[0].args, { p_team_id: team, p_event_id: event, p_hall_id: hall, p_operation_id: operation, p_event_day: laterDay });
  assert.deepEqual(calls[1].args, { p_team_id: team, p_event_id: event, p_hall_id: hall, p_source_id: template,
    p_source_revision: 5, p_expected_configuration_revision: 1, p_operation_id: operation, p_event_day: laterDay });
});

test('applying to a new activity hall makes one call and expects the attached configuration revision', async () => {
  const { client, calls } = fixture();
  const input = { hallId: hall, templateId: template, eventDay: laterDay,
    templateRevision: 5, expectedConfigurationRevision: 0, operationId: operation };
  assert.equal((await applyMapTemplateRevision(client, activityScope, input)).configurationRevision, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'apply_activity_map_copy_for_day');
  assert.equal(calls[0].args.p_expected_configuration_revision, 0);
  const wrongRevision = fixture(() => ({ data: liveConfiguration(laterDay, true, 1), error: null }));
  await assert.rejects(applyMapTemplateRevision(wrongRevision.client, activityScope, input), /版本无法核对/);

  // Pre-migration fallback: when apply_activity_map_copy_for_day is absent (PGRST202), fall back to legacy apply_activity_map_for_day.
  const preMigration = fixture(name => name === 'apply_activity_map_copy_for_day'
    ? { data: null, error: { code: 'PGRST202' } }
    : name === 'apply_activity_map_for_day'
      ? { data: liveConfiguration(laterDay, false, 2), error: null }
      : undefined);
  const legacyResult = await applyMapTemplateRevision(preMigration.client, activityScope, input);
  assert.equal(legacyResult.draft, undefined);
  assert.equal(legacyResult.source?.templateId, template);
  assert.deepEqual(preMigration.calls.map(c => c.name), ['apply_activity_map_copy_for_day', 'apply_activity_map_for_day']);
});

test('an existing activity draft is applied through the same command and keeps its independent live draft reference', async () => {
  const { client, calls } = fixture();
  const result = await applySavedActivityMap(client, activityScope, { hallId: hall, draftId: draft, draftRevision: 1,
    expectedConfigurationRevision: 2, operationId: operation, eventDay: laterDay });
  assert.equal(result.publishedMapId, eventMap);
  assert.equal(result.configurationRevision, 3);
  assert.equal(result.draft?.id, draft);
  assert.equal(result.draft?.revision, 1);
  assert.equal(result.publishedDraftRevision, 1);
  assert.equal(result.source, undefined);
  assert.deepEqual(calls.map(({ name, args }) => ({ name, args })), [{
    name: 'apply_activity_map_for_day',
    args: { p_team_id: team, p_event_id: event, p_hall_id: hall, p_source_id: draft, p_source_revision: 1,
      p_expected_configuration_revision: 2, p_operation_id: operation, p_event_day: laterDay },
  }]);
});

test('cancelling a template binds its draft, exact activity day, and configuration revision', async () => {
  const input = { hallId: hall, draftId: draft, eventDay: laterDay, expectedConfigurationRevision: 2, operationId: operation };
  const { client, calls } = fixture(() => ({ data: { ...configuration(false, laterDay), configuration_revision: 3 }, error: null }));
  const cancelled = await cancelMapTemplateApplication(client, activityScope, input);
  assert.equal(cancelled.draft, undefined);
  assert.equal(cancelled.eventDay, laterDay);
  assert.deepEqual(calls[0].args, { p_team_id: team, p_event_id: event, p_hall_id: hall, p_draft_id: draft,
    p_expected_configuration_revision: 2, p_operation_id: operation, p_event_day: laterDay });
  const mismatched = fixture(() => ({ data: { ...configuration(false, firstDay), configuration_revision: 3 }, error: null }));
  await assert.rejects(cancelMapTemplateApplication(mismatched.client, activityScope, input), /配置无法核对/);
});

test('applying a template rejects missing live maps, coupled drafts, stale revisions, and mismatched source or day', async () => {
  const input = { hallId: hall, templateId: template, templateRevision: 5, expectedConfigurationRevision: 1, operationId: operation, eventDay: laterDay };
  const liveDetached = liveConfiguration(laterDay, true);
  const liveLegacy = liveConfiguration(laterDay, false);
  const coupledDraft = { ...configuration(true, laterDay), published_map_id: eventMap, configuration_revision: 2 };
  const sameIdAsTeam = { ...liveDetached, draft_id: template, draft: { ...detachedDraftRow(1), id: template } };
  for (const invalid of [
    { ...liveDetached, published_map_id: null },
    coupledDraft,
    sameIdAsTeam,
    { ...liveDetached, published_draft_revision: 2 },
    { ...liveDetached, configuration_revision: 4 },
    { ...liveLegacy, source_template_id: other },
    { ...liveLegacy, source_template_revision: 6 },
    liveConfiguration(firstDay, true),
  ]) {
    const { client } = fixture(() => ({ data: invalid, error: null }));
    await assert.rejects(applyMapTemplateRevision(client, activityScope, input));
  }
});

test('invalid input, missing event, wrong account and cancelled calls never dispatch management requests', async () => {
  const { client, state, calls } = fixture();
  await assert.rejects(saveMapHall(client, scope, { id: 'invalid', venueId: venue, name: '東', expectedRevision: 0, operationId: operation }));
  await assert.rejects(saveMapVenue(client, scope, { id: venue, name: '', address: '', description: '', expectedRevision: 0, operationId: operation }));
  await assert.rejects(loadEventMapConfiguration(client, scope));
  await assert.rejects(applyMapTemplateRevision(client, activityScope, { hallId: hall, templateId: template, templateRevision: 0, expectedConfigurationRevision: 1, operationId: operation }));
  state.userId = other;
  await assert.rejects(loadMapAssetCapabilities(client, scope));
  const controller = new AbortController(); controller.abort();
  state.userId = user;
  await assert.rejects(loadMapHalls(client, scope, undefined, controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('management discards results after account changes and pins the initiating bearer', async () => {
  const { client, state, calls } = fixture();
  state.beforeResponse = () => { state.userId = other; state.token = 'other-account-token'; };
  await assert.rejects(attachEventMapHall(client, activityScope, { hallId: hall, operationId: operation }), /账号已变化/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.authorization, 'Bearer owner-token');
});

test('management snapshots scope and command values before authentication awaits', async () => {
  const { client, state, calls } = fixture();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  state.beforeAuth = async call => { if (call === 1) { entered(); await gate; } };
  const mutableScope = { ...scope };
  const input = { id: hall, venueId: venue, name: '東１２３', expectedRevision: 0, operationId: operation };
  const pending = saveMapHall(client, mutableScope, input);
  await ready;
  Object.assign(mutableScope, { teamId: other, userId: other });
  Object.assign(input, { name: 'changed', id: other, expectedRevision: 99 });
  release();
  assert.equal((await pending).name, '東１２３');
  assert.equal(calls[0].args.p_team_id, team);
  assert.equal(calls[0].args.p_hall_id, hall);
  assert.equal(calls[0].args.p_expected_revision, 0);
});

test('map management and apply RPCs surface clear timeout errors on SQLSTATE 57014', async () => {
  const timeout = fixture(() => ({ data: null, error: { code: '57014' } }));
  await assert.rejects(
    applyMapTemplateRevision(timeout.client, activityScope, {
      hallId: hall, templateId: template, templateRevision: 5,
      expectedConfigurationRevision: 0, operationId: operation, eventDay: laterDay,
    }),
    /套用大型地图超时/,
  );
  await assert.rejects(
    applySavedActivityMap(timeout.client, activityScope, {
      hallId: hall, draftId: draft, draftRevision: 1,
      expectedConfigurationRevision: 1, operationId: operation, eventDay: laterDay,
    }),
    /套用大型地图超时/,
  );
  await assert.rejects(
    saveMapHall(timeout.client, scope, { id: hall, venueId: venue, name: '東', expectedRevision: 0, operationId: operation }),
    /云端地图操作超时/,
  );
});
