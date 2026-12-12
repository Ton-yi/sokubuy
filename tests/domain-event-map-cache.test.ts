import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import {
  clearEventMapGeometryCache,
  createMemoryEventMapGeometryCacheStore,
  FieldMapUnavailableError,
  loadEventFieldMap,
  readEventMapGeometryCache,
  writeEventMapGeometryCache,
  type EventMapGeometryCacheKey,
} from '../src/lib/event-maps.ts';

const teamId = '00000000-0000-4000-8000-000000000001';
const eventId = '00000000-0000-4000-8000-000000000002';
const mapId = '00000000-0000-4000-8000-000000000003';
const otherMapId = '00000000-0000-4000-8000-000000000004';
const templateId = '00000000-0000-4000-8000-000000000005';
const version1 = '00000000-0000-4000-8000-000000000011';
const version2 = '00000000-0000-4000-8000-000000000012';
const userA = '00000000-0000-4000-8000-0000000000a1';
const userB = '00000000-0000-4000-8000-0000000000b2';

const templateFile: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT,
  name: '东厅地图',
  numbering: { format: 'hyphenated', numberWidth: 2 },
  background: { name: '会场.png', width: 800, height: 400, opacity: 0.75 },
  cells: [{
    id: 'cell',
    prefix: 'A',
    number: 1,
    split: 'double',
    splitDirection: 'diagonal',
    splitReversed: true,
    geometry: { x: 0.1, y: 0.2, width: 0.4, height: 0.6 },
  }],
};

function makeFastRow(templateVersionId: string, mapName = '东厅地图', targetMapId = mapId) {
  return {
    id: targetMapId,
    hall_id: '00000000-0000-4000-8000-000000000099',
    name: mapName,
    created_at: '2026-12-01T00:00:00.000Z',
    template_id: templateId,
    template_version_id: templateVersionId,
    event_day: '2026-12-12',
    event_name: '冬日即卖会',
    venue_name: '东京国际展示场',
    hall_name: '东1馆',
    schema_version: 1,
    rules: templateFile.numbering,
    units: generateBoothUnits(templateFile.cells, templateFile.numbering),
    units_complete: true,
    background: {},
  };
}

function makeClient(handler: (url: URL, init?: RequestInit) => Promise<Response> | Response) {
  return createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => handler(new URL(String(input)), init),
    },
  });
}

test('map geometry cache strictly isolates by (userId, teamId, eventId, mapId, templateVersionId) and ignores empty userId', async () => {
  const store = createMemoryEventMapGeometryCacheStore();
  const payload = {
    map: {
      id: mapId,
      eventId,
      hallId: 'hall-1',
      name: '东厅',
      createdAt: '2026-12-01T00:00:00.000Z',
      templateId,
      templateVersionId: version1,
      numbering: templateFile.numbering,
      units: generateBoothUnits(templateFile.cells, templateFile.numbering),
    },
    eventDay: '2026-12-12',
    eventName: '冬日即卖会',
    venueName: '会场',
    hallName: '东1馆',
  };

  // Empty userId must NEVER write or read cache.
  const emptyUserKey: EventMapGeometryCacheKey = { userId: '', teamId, eventId, mapId, templateVersionId: version1 };
  await writeEventMapGeometryCache(emptyUserKey, payload, store);
  assert.equal(store.size(), 0);
  assert.equal(await readEventMapGeometryCache(emptyUserKey, store), undefined);

  const keyA: EventMapGeometryCacheKey = { userId: userA, teamId, eventId, mapId, templateVersionId: version1 };
  await writeEventMapGeometryCache(keyA, payload, store);
  assert.equal(store.size(), 1);
  assert.equal((await readEventMapGeometryCache(keyA, store))?.map.templateVersionId, version1);

  // Different teamId, eventId, mapId, or templateVersionId must NOT hit.
  assert.equal(await readEventMapGeometryCache({ ...keyA, teamId: 'other-team' }, store), undefined);
  assert.equal(await readEventMapGeometryCache({ ...keyA, eventId: 'other-event' }, store), undefined);
  assert.equal(await readEventMapGeometryCache({ ...keyA, mapId: otherMapId }, store), undefined);
  assert.equal(await readEventMapGeometryCache({ ...keyA, templateVersionId: version2 }, store), undefined);

  // Switching to userB must NOT hit userA's cache AND must purge userA's stale entry!
  assert.equal(await readEventMapGeometryCache({ ...keyA, userId: userB }, store), undefined);
  assert.equal(store.size(), 0, 'reading as userB must purge userA residue');
});

test('clearEventMapGeometryCache wipes all entries on logout and removes other users on account switch', async () => {
  const store = createMemoryEventMapGeometryCacheStore();
  const makePayload = (ver: string) => ({
    map: {
      id: mapId,
      eventId,
      hallId: 'hall-1',
      name: '东厅',
      createdAt: '2026-12-01T00:00:00.000Z',
      templateId,
      templateVersionId: ver,
      numbering: templateFile.numbering,
      units: generateBoothUnits(templateFile.cells, templateFile.numbering),
    },
    eventDay: '2026-12-12',
    eventName: '冬日即卖会',
    hallName: '东1馆',
  });

  await writeEventMapGeometryCache({ userId: userA, teamId, eventId, mapId, templateVersionId: version1 }, makePayload(version1), store);
  assert.equal(store.size(), 1);

  // Keep userB -> purges userA.
  await clearEventMapGeometryCache({ keepUserId: userB }, store);
  assert.equal(store.size(), 0);

  // Write for userB, then keep userB -> retains userB.
  await writeEventMapGeometryCache({ userId: userB, teamId, eventId, mapId, templateVersionId: version1 }, makePayload(version1), store);
  await clearEventMapGeometryCache({ keepUserId: userB }, store);
  assert.equal(store.size(), 1);

  // Logout (no keepUserId) -> clears everything.
  await clearEventMapGeometryCache(undefined, store);
  assert.equal(store.size(), 0);
});

test('loadEventFieldMap hits cache in 0ms without calling get_event_field_map when templateVersionId matches, and invalidates old version on upgrade', async () => {
  const store = createMemoryEventMapGeometryCacheStore();
  let currentRemoteVersion = version1;
  let currentMapName = '东厅 v1';
  let getFieldMapCalls = 0;
  let versionProbeCalls = 0;

  const client = makeClient(url => {
    if (url.pathname === '/rest/v1/rpc/get_event_field_map') {
      getFieldMapCalls++;
      return Response.json(makeFastRow(currentRemoteVersion, currentMapName));
    }
    if (url.pathname === '/rest/v1/event_maps' && url.searchParams.get('select') === 'template_version_id') {
      versionProbeCalls++;
      return Response.json([{ template_version_id: currentRemoteVersion }]);
    }
    throw new Error(`Unexpected request: ${url.pathname}?${url.searchParams}`);
  });

  const location = { teamId, eventId, mapId };
  const signal = new AbortController().signal;

  // 1. Cold first load (cache empty): calls get_event_field_map once and populates cache.
  const first = await loadEventFieldMap(client, location, signal, false, userA, { cacheStore: store });
  assert.equal(first.map.templateVersionId, version1);
  assert.equal(first.map.name, '东厅 v1');
  assert.equal(getFieldMapCalls, 1);
  assert.equal(versionProbeCalls, 0);
  assert.equal(store.size(), 1);

  // 2. Known templateVersionId from directory (map switch): 0ms cache hit, ZERO RPCs!
  const second = await loadEventFieldMap(client, location, signal, false, userA, {
    expectedTemplateVersionId: version1,
    cacheStore: store,
  });
  assert.equal(second.map.templateVersionId, version1);
  assert.equal(second.map.name, '东厅 v1');
  assert.equal(getFieldMapCalls, 1, 'must NOT call get_event_field_map on version-matched cache hit');
  assert.equal(versionProbeCalls, 0, 'must NOT probe version when expectedTemplateVersionId is already known');

  // 3. Cold reload without expectedTemplateVersionId: probes lightweight loadEventMapVersionId, matches cache, ZERO get_event_field_map calls!
  const third = await loadEventFieldMap(client, location, signal, false, userA, { cacheStore: store });
  assert.equal(third.map.templateVersionId, version1);
  assert.equal(getFieldMapCalls, 1, 'must NOT call get_event_field_map when probed version matches cached snapshot');
  assert.equal(versionProbeCalls, 1);

  // 4. Map template replaced to version2: misses cache, fetches new version, deletes old version1 entry!
  currentRemoteVersion = version2;
  currentMapName = '东厅 v2';
  const fourth = await loadEventFieldMap(client, location, signal, false, userA, {
    expectedTemplateVersionId: version2,
    cacheStore: store,
  });
  assert.equal(fourth.map.templateVersionId, version2);
  assert.equal(fourth.map.name, '东厅 v2');
  assert.equal(getFieldMapCalls, 2);
  assert.equal(store.size(), 1, 'old version1 entry must be deleted when version2 is stored');
  assert.equal(
    await readEventMapGeometryCache({ userId: userA, teamId, eventId, mapId, templateVersionId: version1 }, store),
    undefined,
  );
  assert.equal(
    (await readEventMapGeometryCache({ userId: userA, teamId, eventId, mapId, templateVersionId: version2 }, store))?.map.name,
    '东厅 v2',
  );
});

test('loadEventFieldMap rejects revoked access (42501 on version probe) and evicts cached entry', async () => {
  const store = createMemoryEventMapGeometryCacheStore();
  let revoked = false;
  const client = makeClient(url => {
    if (url.pathname === '/rest/v1/rpc/get_event_field_map') {
      return Response.json(makeFastRow(version1));
    }
    if (url.pathname === '/rest/v1/event_maps' && url.searchParams.get('select') === 'template_version_id') {
      if (revoked) return Response.json({ code: '42501', message: 'permission denied' }, { status: 403 });
      return Response.json([{ template_version_id: version1 }]);
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  });

  const location = { teamId, eventId, mapId };
  const signal = new AbortController().signal;
  await loadEventFieldMap(client, location, signal, false, userA, { cacheStore: store });
  assert.equal(store.size(), 1);

  revoked = true;
  await assert.rejects(
    loadEventFieldMap(client, location, signal, false, userA, { cacheStore: store }),
    FieldMapUnavailableError,
  );
  assert.equal(store.size(), 0, 'revoked map cache entry must be removed');
});

test('non-browser environment without indexedDB degrades safely as no-op cache', async () => {
  const key: EventMapGeometryCacheKey = { userId: userA, teamId, eventId, mapId, templateVersionId: version1 };
  assert.equal(await readEventMapGeometryCache(key), undefined);
  await clearEventMapGeometryCache();
  await clearEventMapGeometryCache({ keepUserId: userA });
});
