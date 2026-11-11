import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { defaultEventMap, eventFieldHash, eventFieldLocation, FieldMapUnavailableError, loadEventBooths, loadEventFieldMap, loadEventMaps, loadEventMapVersionId, publishEventMap } from '../src/lib/event-maps.ts';

function reply(rows: unknown[], total: number) {
  return Response.json(rows, { headers: { 'content-range': `*/${total}` } });
}

function clientWith(fetch: typeof globalThis.fetch) {
  return createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch },
  });
}

test('map metadata is scoped to the chosen activity and omits template contents', async () => {
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/rest/v1/event_maps');
    assert.equal(url.searchParams.get('team_id'), 'eq.team');
    assert.equal(url.searchParams.get('event_id'), 'eq.event');
    assert.equal(url.searchParams.get('select'), 'id,name,event_day,hall:halls(id,name,venue:venues(id,name)),template:template_versions(version)');
    assert.equal(init?.method, 'GET');
    return reply([], 0);
  });
  assert.deepEqual(await loadEventMaps(client, 'team', 'event', new AbortController().signal), []);
});

test('the default map selects today, the next scheduled day or the last available day', () => {
  const maps = [
    { id: 'second', name: '东厅', event_day: '2026-11-14', hall: null, template: null },
    { id: 'first', name: '东厅', event_day: '2026-11-12', hall: null, template: null },
  ];
  assert.equal(defaultEventMap(maps, '2026-11-12')?.id, 'first');
  assert.equal(defaultEventMap(maps, '2026-11-13')?.id, 'second');
  assert.equal(defaultEventMap(maps, '2026-11-15')?.id, 'second');
});

test('booth reads include the map ID on every page, even under a server row cap', async () => {
  const rows = ['A-01a', 'A-01b'].map((code, i) => ({ id: `booth-${i}`, code, geometry: { x: i / 2, y: 0, width: 0.5, height: 1 } }));
  const offsets: number[] = [];
  const client = clientWith(async input => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/rest/v1/event_booths');
    assert.equal(url.searchParams.get('team_id'), 'eq.team');
    assert.equal(url.searchParams.get('event_id'), 'eq.event');
    assert.equal(url.searchParams.get('event_map_id'), 'eq.map');
    const offset = Number(url.searchParams.get('offset'));
    offsets.push(offset);
    return reply(rows.slice(offset, offset + 1), rows.length);
  });
  assert.deepEqual(await loadEventBooths(client, 'team', 'event', 'map', new AbortController().signal), rows);
  assert.deepEqual(offsets, [0, 1]);
});

test('a changing authorized row count discards the partial map response', async () => {
  const client = clientWith(async input => new URL(String(input)).searchParams.get('offset') === '0'
    ? reply([{ id: 'one', name: '地图' }], 2) : reply([], 0));
  await assert.rejects(loadEventMaps(client, 'team', 'event', new AbortController().signal), /地图清单有变化/);
});

const scope = { teamId: '00000000-0000-4000-8000-000000000001', eventId: '00000000-0000-4000-8000-000000000002', mapId: '00000000-0000-4000-8000-000000000003' };
const operationId = '00000000-0000-4000-8000-000000000004';
const path = `${scope.teamId}/${scope.eventId}/${operationId}`;
const file: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT, name: '东厅地图', numbering: { format: 'hyphenated', numberWidth: 2 },
  background: { name: '会场.png', width: 800, height: 400, opacity: .75 },
  cells: [{ id: 'cell', prefix: 'A', number: 1, split: 'double', splitDirection: 'diagonal', splitReversed: true,
    geometry: { x: .1, y: .2, width: .4, height: .6 } }],
};

test('field map reads distinguish unavailable maps from failures that can be retried', async () => {
  const signal = new AbortController().signal;
  const denied = clientWith(async () => Response.json({ code: '42501', message: 'Denied' }, { status: 403 }));
  await assert.rejects(loadEventMaps(denied, scope.teamId, scope.eventId, signal), FieldMapUnavailableError);
  await assert.rejects(loadEventFieldMap(denied, scope, signal), FieldMapUnavailableError);
  assert.equal(await loadEventMapVersionId(denied, scope, signal), null);

  const hidden = clientWith(async () => Response.json([]));
  await assert.rejects(loadEventFieldMap(hidden, scope, signal), FieldMapUnavailableError);
  const failed = clientWith(async () => Response.json({ code: 'PGRST000', message: 'Unavailable' }, { status: 400 }));
  await assert.rejects(loadEventFieldMap(failed, scope, signal), cause =>
    cause instanceof Error && !(cause instanceof FieldMapUnavailableError));
});

test('a duplicate private upload can resume the same publication request', async () => {
  const requests: string[] = [];
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.pathname.startsWith('/storage/v1/')) {
      assert.equal(init?.method, 'POST');
      return Response.json({ statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }, { status: 409 });
    }
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.p_operation_id, operationId);
    assert.deepEqual(payload.p_background, { ...file.background, path });
    assert.deepEqual(payload.p_cells, file.cells);
    assert.deepEqual(payload.p_groups, []);
    return Response.json({ id: scope.mapId, hall_id: 'hall', booth_count: 2, revision: '1' });
  });
  const published = await publishEventMap(client, { ...scope, operationId, file, location: { venueId: 'venue', hallId: 'hall', hallName: '东厅' },
    image: { name: '会场.png', width: 800, height: 400, blob: new Blob(['image'], { type: 'image/png' }) } });
  assert.equal(published.id, scope.mapId);
  assert.deepEqual(requests, [`/storage/v1/object/stallrun-event-maps/${path}`, '/rest/v1/rpc/publish_event_map']);
});

test('publication sends named cell groups separately from booth geometry', async () => {
  const grouped: MapTemplateFile = {
    ...file,
    cells: [0, 1].map(index => ({ ...file.cells[0], id: `cell-${index}`, number: index + 1,
      geometry: { x: index / 2, y: 0, width: .5, height: 1 } })),
    groups: [{ id: 'aisle', name: '东侧通道', cellIds: ['cell-1', 'cell-0'] }],
  };
  const client = clientWith(async (input, init) => {
    assert.equal(new URL(String(input)).pathname, '/rest/v1/rpc/publish_event_map');
    const payload = JSON.parse(String(init?.body));
    assert.deepEqual(payload.p_groups, grouped.groups);
    assert.deepEqual(payload.p_cells, grouped.cells);
    return Response.json({ id: scope.mapId, hall_id: 'hall', booth_count: 4, revision: '1' });
  });
  await publishEventMap(client, { ...scope, operationId, file: grouped, location: { venueId: 'venue', hallId: 'hall', hallName: '东厅' } });
});

test('field links preserve the target task and notification view within a valid activity route', () => {
  const taskId = '12345678-1234-1234-1234-123456789abc';
  const target = { ...scope, taskId, view: 'deferred' as const };
  assert.deepEqual(eventFieldLocation(eventFieldHash(target)), target);
  assert.deepEqual(eventFieldLocation(eventFieldHash({ ...scope, view: 'chat' })), { ...scope, view: 'chat' });
  const chat = { ...scope, view: 'chat' as const, chatRoomId: taskId };
  assert.deepEqual(eventFieldLocation(eventFieldHash(chat)), chat);
  assert.equal(eventFieldLocation(eventFieldHash(chat) + '&room=' + taskId), null);
  assert.equal(eventFieldLocation(eventFieldHash(target) + '&room=' + taskId), null);
  assert.equal(eventFieldLocation(eventFieldHash(scope) + '?view=chat&room=unknown'), null);
  assert.equal(eventFieldLocation(eventFieldHash(target) + '&task=' + taskId), null);
  assert.equal(eventFieldLocation(eventFieldHash(scope) + '?view=unrecognized'), null);
});

test('field retries a changing map version before returning the scoped image and booth geometry', async () => {
  assert.deepEqual(eventFieldLocation(eventFieldHash(scope)), scope);
  const geometry = file.cells[0].geometry;
  let detailReads = 0;
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/storage/v1/')) {
      assert.equal(url.pathname, `/storage/v1/object/stallrun-event-maps/${path}`);
      assert.equal(init?.cache, 'no-store');
      return new Response('test image', { headers: { 'Content-Type': 'image/png' } });
    }
    assert.equal(url.searchParams.get('team_id'), `eq.${scope.teamId}`);
    assert.equal(url.searchParams.get('event_id'), `eq.${scope.eventId}`);
    if (url.pathname.endsWith('/event_maps')) {
      assert.equal(url.searchParams.get('id'), `eq.${scope.mapId}`);
      if (url.searchParams.get('select') === 'template_version_id') return Response.json([{ template_version_id: 'current-version' }]);
      const version = ++detailReads === 1 ? 'previous-version' : 'current-version';
      return Response.json([{ id: scope.mapId, hall_id: 'hall', name: file.name, event_day: '2026-11-12', created_at: '2026-11-06T01:00:00+00:00',
        template_version_id: version, template: { template_id: 'template' }, event: { name: '测试活动' }, hall: { name: '东厅', venue: { name: '测试会场' } },
        schema_version: 1, rules: file.numbering, units: generateBoothUnits(file.cells, file.numbering), background: { ...file.background, path } }]);
    }
    assert.equal(url.searchParams.get('event_map_id'), `eq.${scope.mapId}`);
    return reply([1, 0].map((part, index) => ({ id: `cloud-${part}`, code: index === 0 ? 'A-01a' : 'A-01b',
      geometry: { ...geometry, diagonal: { direction: 'diagonal', part } } })), 2);
  });
  const result = await loadEventFieldMap(client, scope, new AbortController().signal);
  assert.equal(detailReads, 2);
  assert.equal(result.map.templateVersionId, 'current-version');
  assert.deepEqual(result.map.units.map(unit => [unit.id, unit.code, unit.hitArea.diagonal?.part]),
    [['cloud-1', 'A-01a', 1], ['cloud-0', 'A-01b', 0]]);
  assert.deepEqual(result.background, file.background);
  assert.equal(result.eventDay, '2026-11-12');
  assert.equal(result.venueName, '测试会场');
  assert.equal(await result.image?.text(), 'test image');
});
