import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import {
  defaultEventMap, loadEventMaps, previewEventMapReplacementWithPreferences, type EventMapRow,
} from '../src/lib/event-maps.ts';
import { groupFieldEventMaps, orderFieldEventMaps } from '../src/lib/field-event-menu.ts';
import { groupCurrentDayFieldMaps } from '../src/lib/field-menu-progress.ts';
import {
  applyActivityMapWithPreferences,
  unapplyActivityMap,
  type EventMapHallConfiguration,
} from '../src/lib/map-management.ts';
import {
  loadActivityVenuesWithOrder,
  reorderActivityMapLocations,
} from '../src/lib/activity-map-venues.ts';
import {
  buildApplyPreferenceDayPlans,
  formatBoothSeparatorSample,
  moveLocationId,
  sortActivityHalls,
  sortActivityVenues,
} from '../src/lib/map-lifecycle-preferences.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { REHEARSAL_IDS } from '../src/lib/rehearsal-field-dataset.ts';

const TEAM_ID = '00000000-0000-4000-8000-000000000101';
const EVENT_ID = '00000000-0000-4000-8000-000000000102';
const USER_ID = '00000000-0000-4000-8000-000000000103';
const VENUE_A = '00000000-0000-4000-8000-000000000201';
const VENUE_B = '00000000-0000-4000-8000-000000000202';
const HALL_A1 = '00000000-0000-4000-8000-000000000301';
const HALL_A2 = '00000000-0000-4000-8000-000000000302';
const HALL_B1 = '00000000-0000-4000-8000-000000000303';
const TEMPLATE_ID = '00000000-0000-4000-8000-000000000401';
const MAP_1 = '00000000-0000-4000-8000-000000000501';
const MAP_2 = '00000000-0000-4000-8000-000000000502';
const MAP_3 = '00000000-0000-4000-8000-000000000503';
const VER_1 = '00000000-0000-4000-8000-000000000601';
const OP_1 = '00000000-0000-4000-8000-000000000701';
const OP_2 = '00000000-0000-4000-8000-000000000702';

const scope = { userId: USER_ID, teamId: TEAM_ID, eventId: EVENT_ID, localScope: `event:${EVENT_ID}` };

function makeClient(handler: (pathname: string, body: unknown, url: URL) => Response | Promise<Response>) {
  const client = createClient('https://wave6.example.test', 'anon-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        return handler(url.pathname, body, url);
      },
    },
  });
  Object.defineProperty(client.auth, 'getSession', {
    value: async () => ({
      data: { session: { access_token: 'tok-wave6', user: { id: USER_ID } } },
      error: null,
    }),
  });
  return client;
}

function sampleTemplate(format: 'hyphenated' | 'compact' = 'hyphenated'): CloudMapDraft {
  const file: MapTemplateFile = {
    format: MAP_TEMPLATE_FILE_FORMAT,
    name: '東123標準圖',
    numbering: { format, numberWidth: 2, splitNumbering: 'suffix' },
    cells: [
      {
        id: 'c1',
        prefix: 'あ',
        number: 1,
        split: 'double',
        splitDirection: 'vertical',
        geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
      },
    ],
  };
  return {
    id: TEMPLATE_ID,
    teamId: TEAM_ID,
    revision: 3,
    scope: `team:${TEAM_ID}`,
    file,
    hallId: HALL_A1,
    venueId: VENUE_A,
    savedAt: '2026-12-20T00:00:00.000Z',
  };
}

function emptyConfigRow(eventDay: string | null, revision = 3) {
  return {
    team_id: TEAM_ID,
    event_id: EVENT_ID,
    venue_id: VENUE_A,
    venue_name: '東京ビッグサイト',
    hall_id: HALL_A1,
    hall_name: '東123',
    event_day: eventDay,
    configuration_revision: revision,
    draft_id: null,
    draft_revision: null,
    draft_name: null,
    source_template_id: null,
    source_template_revision: null,
    source_template_name: null,
    source_applied_at: null,
    published_map_id: null,
    published_draft_revision: null,
    updated_at: '2026-12-21T05:00:00.000Z',
    updated_by: USER_ID,
    draft: null,
  };
}

test('Wave 6-1: unapplyActivityMap handles direct unapply, active-task preflight, confirmed unmap, and settled/purchased refusals', async () => {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const client = makeClient((path, body) => {
    const payload = (body ?? {}) as Record<string, unknown>;
    calls.push({ path, body: payload });
    assert.equal(path, '/rest/v1/rpc/unapply_activity_map');
    if (payload.p_event_days && Array.isArray(payload.p_event_days) && payload.p_event_days[0] === '2026-12-30' && !payload.p_confirm_unmap_tasks) {
      return Response.json({
        teamId: TEAM_ID, eventId: EVENT_ID, hallId: HALL_A1, eventDays: ['2026-12-30'],
        unapplied: false, reason: 'active_tasks', activeTaskCount: 4,
      });
    }
    if (payload.p_event_days && Array.isArray(payload.p_event_days) && payload.p_event_days[0] === '2026-12-31') {
      return Response.json({
        teamId: TEAM_ID, eventId: EVENT_ID, hallId: HALL_A1, eventDays: ['2026-12-31'],
        unapplied: false, reason: 'settled_day', activeTaskCount: 0,
      });
    }
    if (payload.p_event_days && Array.isArray(payload.p_event_days) && payload.p_event_days[0] === '2027-01-01') {
      return Response.json({
        teamId: TEAM_ID, eventId: EVENT_ID, hallId: HALL_A1, eventDays: ['2027-01-01'],
        unapplied: false, reason: 'purchased_tasks', activeTaskCount: 2,
      });
    }
    return Response.json({
      teamId: TEAM_ID, eventId: EVENT_ID, hallId: HALL_A1, eventDays: ['2026-12-30'],
      unapplied: true, unappliedMapCount: 1, unmappedTaskCount: 4, activeTaskCount: 4,
      configurations: [emptyConfigRow('2026-12-30', 4)], revision: '99',
    });
  });

  // 1) Preflight with unpurchased tasks returns unapplied=false + exact activeTaskCount
  const preflight = await unapplyActivityMap(client, scope, {
    hallId: HALL_A1, eventDays: ['2026-12-30'], operationId: OP_1,
  });
  assert.deepEqual(preflight, { unapplied: false, reason: 'active_tasks', activeTaskCount: 4 });

  // 2) Confirmed unmap succeeds and returns updated blank configuration
  const confirmed = await unapplyActivityMap(client, scope, {
    hallId: HALL_A1, eventDays: ['2026-12-30'], operationId: OP_2, confirmUnmapTasks: true, expectedTaskCount: 4,
  });
  assert.equal(confirmed.unapplied, true);
  if (confirmed.unapplied) {
    assert.equal(confirmed.unappliedMapCount, 1);
    assert.equal(confirmed.unmappedTaskCount, 4);
    assert.equal(confirmed.configurations.length, 1);
    assert.equal(confirmed.configurations[0].publishedMapId, undefined);
    assert.equal(confirmed.configurations[0].draft, undefined);
  }

  // 3) Settled day and purchased tasks surface explicit refusal errors
  await assert.rejects(
    () => unapplyActivityMap(client, scope, { hallId: HALL_A1, eventDays: ['2026-12-31'], operationId: OP_1 }),
    /结算|冻结/,
  );
  await assert.rejects(
    () => unapplyActivityMap(client, scope, { hallId: HALL_A1, eventDays: ['2027-01-01'], operationId: OP_1 }),
    /实购|采购/,
  );

  // 4) Optimistic expectedTargets pass through and surface conflict errors on PT409
  const staleClient = makeClient((path, body) => {
    assert.equal(path, '/rest/v1/rpc/unapply_activity_map');
    const payload = body as Record<string, unknown>;
    assert.deepEqual(payload.p_expected_targets, [{
      eventDay: '2026-12-30',
      expectedConfigurationRevision: 4,
      expectedMapId: MAP_1,
      expectedVersionId: VER_1,
    }]);
    return Response.json({ code: 'PT409', message: 'The activity map was updated elsewhere.' }, { status: 409 });
  });
  await assert.rejects(
    () => unapplyActivityMap(staleClient, scope, {
      hallId: HALL_A1,
      eventDays: ['2026-12-30'],
      operationId: OP_1,
      expectedTargets: [{
        eventDay: '2026-12-30',
        expectedConfigurationRevision: 4,
        expectedMapId: MAP_1,
        expectedVersionId: VER_1,
      }],
    }),
    /已在其他页面更新/,
  );

  // 5) Preference-aware replacement preview passes chosen boothHyphenated to the server
  const previewClient = makeClient((path, body) => {
    assert.equal(path, '/rest/v1/rpc/preview_activity_map_replacement_with_preferences');
    const payload = body as Record<string, unknown>;
    assert.equal(payload.p_map_id, MAP_1);
    assert.equal(payload.p_source_id, TEMPLATE_ID);
    assert.equal(payload.p_source_revision, 2);
    assert.equal(payload.p_booth_hyphenated, false);
    return Response.json({ template_version_id: VER_1, blocked: [], matched_count: 3, booth_count: 24 });
  });
  const preview = await previewEventMapReplacementWithPreferences(previewClient, {
    teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_1, templateId: TEMPLATE_ID, templateRevision: 2,
    expectedUserId: USER_ID, boothHyphenated: false,
  }, new AbortController().signal);
  assert.deepEqual(preview.blocked, []);
  assert.equal(preview.matched_count, 3);
  assert.equal(calls.length, 4);
});

test('Wave 6-2: apply preferences build uniform plans and single-day overrides, format live samples, and submit atomically', async () => {
  const tpl = sampleTemplate('hyphenated');
  assert.equal(formatBoothSeparatorSample(tpl, true), 'あ-01a');
  assert.equal(formatBoothSeparatorSample(tpl, false), 'あ01a');

  const days = [
    { date: '2026-12-30', number: 1 },
    { date: '2026-12-31', number: 2 },
    { date: '2027-01-01', number: 3 },
  ];
  const configs: EventMapHallConfiguration[] = [
    {
      teamId: TEAM_ID, eventId: EVENT_ID, venue: { id: VENUE_A, name: '東京' },
      hall: { id: HALL_A1, name: '東123', venue_id: VENUE_A }, eventDay: '2026-12-30',
      configurationRevision: 1, updatedAt: '2026-12-20T00:00:00.000Z',
    },
  ];
  const publishedMaps: EventMapRow[] = [
    {
      id: MAP_2, name: '舊圖', event_day: '2026-12-31', template_version_id: VER_1,
      hall: { id: HALL_A1, name: '東123', venue: { id: VENUE_A, name: '東京' } }, template: { version: 1 },
    },
  ];

  // Uniform across all 3 days, with Day 3 overriding BOTH mapName and boothHyphenated
  const plans = buildApplyPreferenceDayPlans({
    hallId: HALL_A1,
    selectedDays: days,
    uniformName: 'C109 東123',
    uniformHyphenated: true,
    perDayOverrides: {
      '2027-01-01': { mapName: 'C109 東123（最終日特設）', boothHyphenated: false },
    },
    configurations: configs,
    publishedMaps,
    replacementVersionsByDay: new Map([['2026-12-31', VER_1]]),
  });

  assert.equal(plans.length, 3);
  assert.deepEqual(plans[0], {
    eventDay: '2026-12-30',
    expectedConfigurationRevision: 1,
    mapName: 'C109 東123',
    boothHyphenated: true,
  });
  assert.deepEqual(plans[1], {
    eventDay: '2026-12-31',
    expectedConfigurationRevision: 0,
    mapName: 'C109 東123',
    boothHyphenated: true,
    replaceMapId: MAP_2,
    expectedVersionId: VER_1,
  });
  assert.deepEqual(plans[2], {
    eventDay: '2027-01-01',
    expectedConfigurationRevision: 0,
    mapName: 'C109 東123（最終日特設）',
    boothHyphenated: false,
  });

  let capturedBody: Record<string, unknown> | undefined;
  const client = makeClient((path, body) => {
    assert.equal(path, '/rest/v1/rpc/apply_activity_map_with_preferences');
    capturedBody = body as Record<string, unknown>;
    return Response.json({
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      hallId: HALL_A1,
      revision: '108',
      results: [
        {
          eventDay: '2026-12-30',
          action: 'apply',
          mapId: MAP_1,
          mapName: 'C109 東123',
          boothHyphenated: true,
          boothCount: 2,
          configuration: { ...emptyConfigRow('2026-12-30', 2), published_map_id: MAP_1 },
        },
        {
          eventDay: '2027-01-01',
          action: 'apply',
          mapId: MAP_3,
          mapName: 'C109 東123（最終日特設）',
          boothHyphenated: false,
          boothCount: 2,
          configuration: { ...emptyConfigRow('2027-01-01', 2), published_map_id: MAP_3 },
        },
      ],
    });
  });

  const applied = await applyActivityMapWithPreferences(client, scope, {
    hallId: HALL_A1,
    sourceId: TEMPLATE_ID,
    sourceRevision: 3,
    dayPlans: [plans[0], plans[2]],
    operationId: OP_1,
  });
  assert.equal(applied.results.length, 2);
  assert.equal(applied.results[0].mapName, 'C109 東123');
  assert.equal(applied.results[0].boothHyphenated, true);
  assert.equal(applied.results[1].mapName, 'C109 東123（最終日特設）');
  assert.equal(applied.results[1].boothHyphenated, false);
  assert.ok(Array.isArray(capturedBody?.p_day_plans));
});

test('Wave 6-3: custom venue & hall sort_order drives management lists, loadEventMaps, LiveFieldPage default/cycle order, and FieldMapNavMenu', async () => {
  // 1) Pure reorder + sorting helpers
  assert.deepEqual(moveLocationId([VENUE_A, VENUE_B], VENUE_B, -1), [VENUE_B, VENUE_A]);
  assert.deepEqual(moveLocationId([VENUE_A, VENUE_B], VENUE_A, -1), [VENUE_A, VENUE_B]);

  const sortedVenues = sortActivityVenues(
    [{ id: VENUE_A, name: 'A会场' }, { id: VENUE_B, name: 'B会场' }],
    new Map([[VENUE_B, 0], [VENUE_A, 1]]),
  );
  assert.deepEqual(sortedVenues.map(v => v.id), [VENUE_B, VENUE_A]);

  const sortedHalls = sortActivityHalls(
    [
      { id: HALL_A1, name: '1号厅', venue_id: VENUE_A },
      { id: HALL_A2, name: '2号厅', venue_id: VENUE_A },
    ],
    new Map([[HALL_A2, 0], [HALL_A1, 1]]),
  );
  assert.deepEqual(sortedHalls.map(h => h.id), [HALL_A2, HALL_A1]);

  // 2) LiveFieldPage ordering (Venue sort_order -> Hall sort_order overrides alphabetical/title order)
  const maps: EventMapRow[] = [
    {
      id: MAP_1, name: '1地图', event_day: '2026-12-30',
      venue_sort_order: 1, hall_sort_order: 1,
      hall: { id: HALL_A1, name: 'A1厅', venue: { id: VENUE_A, name: 'A会场' } },
      template: { version: 1 },
    },
    {
      id: MAP_2, name: '2地图', event_day: '2026-12-30',
      venue_sort_order: 1, hall_sort_order: 0,
      hall: { id: HALL_A2, name: 'A2厅', venue: { id: VENUE_A, name: 'A会场' } },
      template: { version: 1 },
    },
    {
      id: MAP_3, name: '9地图', event_day: '2026-12-30',
      venue_sort_order: 0, hall_sort_order: 0,
      hall: { id: HALL_B1, name: 'Z厅', venue: { id: VENUE_B, name: 'Z会场' } },
      template: { version: 1 },
    },
  ];
  // Expected order: VENUE_B (0)/HALL_B1 (0) -> VENUE_A (1)/HALL_A2 (0) -> VENUE_A (1)/HALL_A1 (1)
  assert.deepEqual(orderFieldEventMaps(maps).map(m => m.id), [MAP_3, MAP_2, MAP_1]);
  assert.equal(defaultEventMap(maps, '2026-12-30')?.id, MAP_3);
  assert.deepEqual(
    groupCurrentDayFieldMaps(maps, '2026-12-30').map(h => h.key),
    [HALL_B1, HALL_A2, HALL_A1],
  );
  assert.deepEqual(
    groupFieldEventMaps(maps, '2026-12-30')[0].halls.map(h => h.key),
    [HALL_B1, HALL_A2, HALL_A1],
  );

  // 3) RPC clients: loadActivityVenuesWithOrder, reorderActivityMapLocations, and loadEventMaps(includeFieldMetadata=true)
  const client = makeClient((path, body) => {
    if (path === '/rest/v1/rpc/list_activity_map_venues') {
      return Response.json({
        teamId: TEAM_ID, eventId: EVENT_ID, orderRevision: 2,
        venues: [
          { id: VENUE_B, name: 'Z会场', sortOrder: 0 },
          { id: VENUE_A, name: 'A会场', sortOrder: 1 },
        ],
        hallOrders: { [HALL_A2]: 0, [HALL_A1]: 1, [HALL_B1]: 0 },
      });
    }
    if (path === '/rest/v1/rpc/reorder_activity_map_locations') {
      const payload = body as Record<string, unknown>;
      assert.equal(payload.p_kind, 'hall');
      assert.equal(payload.p_venue_id, VENUE_A);
      assert.equal(payload.p_expected_revision, 2);
      assert.deepEqual(payload.p_ordered_ids, [HALL_A2, HALL_A1]);
      return Response.json({
        teamId: TEAM_ID, eventId: EVENT_ID, kind: 'hall', venueId: VENUE_A,
        orderedIds: [HALL_A2, HALL_A1], orderRevision: 3, revision: '120',
      });
    }
    if (path === '/rest/v1/rpc/list_event_maps_ordered') {
      return Response.json([maps[2], maps[1], maps[0]]);
    }
    throw new Error(`Unexpected RPC path: ${path}`);
  });

  const loadedVenues = await loadActivityVenuesWithOrder(client, scope);
  assert.equal(loadedVenues.orderRevision, 2);
  assert.deepEqual(loadedVenues.venues.map(v => v.id), [VENUE_B, VENUE_A]);
  assert.equal(loadedVenues.hallOrders[HALL_A2], 0);
  assert.equal(loadedVenues.hallOrders[HALL_A1], 1);

  const reordered = await reorderActivityMapLocations(client, scope, {
    kind: 'hall', venueId: VENUE_A, orderedIds: [HALL_A2, HALL_A1], expectedRevision: 2, operationId: OP_1,
  });
  assert.equal(reordered.orderRevision, 3);
  assert.deepEqual(reordered.orderedIds, [HALL_A2, HALL_A1]);

  const orderedRows = await loadEventMaps(client, TEAM_ID, EVENT_ID, new AbortController().signal, true, { includeOrder: true });
  assert.deepEqual(orderedRows.map(m => m.id), [MAP_3, MAP_2, MAP_1]);
  assert.equal(orderedRows[0].venue_sort_order, 0);
  assert.equal(orderedRows[1].hall_sort_order, 0);
});

test('Wave 6-3b: #field rehearsal sandbox persists custom hall order and drives LiveFieldPage map ordering', async () => {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => { memory.set(k, v); },
    removeItem: (k: string) => { memory.delete(k); },
    key: (i: number) => [...memory.keys()][i] ?? null,
    get length() { return memory.size; },
    clear: () => { memory.clear(); },
  } as Storage;

  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const initialIds = orderFieldEventMaps(sandbox.maps).map(m => m.id);
  assert.ok(initialIds.includes(REHEARSAL_IDS.mapEastId));
  assert.ok(initialIds.includes(REHEARSAL_IDS.mapWestId));

  // Reorder halls via the exact same RPC on the rehearsal client: put West hall BEFORE East hall
  const { data, error } = await sandbox.client.rpc('reorder_activity_map_locations', {
    p_team_id: sandbox.location.teamId,
    p_event_id: sandbox.location.eventId,
    p_kind: 'hall',
    p_venue_id: REHEARSAL_IDS.venueId,
    p_ordered_ids: [REHEARSAL_IDS.hallWestId, REHEARSAL_IDS.hallEastId],
    p_expected_revision: 0,
    p_operation_id: OP_1,
  });
  assert.equal(error, null);
  assert.equal((data as { orderRevision?: number }).orderRevision, 1);

  const afterOrder = orderFieldEventMaps(sandbox.maps);
  assert.equal(afterOrder[0].hall?.id, REHEARSAL_IDS.hallWestId);
  assert.equal(afterOrder[1].hall?.id, REHEARSAL_IDS.hallEastId);
  assert.equal(defaultEventMap(sandbox.maps, '2026-12-30')?.hall?.id, REHEARSAL_IDS.hallWestId);

  // Persists across reload of the rehearsal sandbox
  const reloaded = createRehearsalSupabaseClient({ storage });
  assert.equal(orderFieldEventMaps(reloaded.maps)[0].hall?.id, REHEARSAL_IDS.hallWestId);
});
