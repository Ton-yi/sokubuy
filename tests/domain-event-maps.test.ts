import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { defaultEventMap, eventFieldHash, eventFieldLocation, FieldMapUnavailableError, loadEventBooths, loadEventFieldMap, loadEventMaps, loadEventMapVersionId, previewEventMapReplacement, replaceEventMap } from '../src/lib/event-maps.ts';

function reply(rows: unknown[], total: number) {
  return Response.json(rows, { headers: { 'content-range': `*/${total}` } });
}

function clientWith(fetch: typeof globalThis.fetch) {
  return createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => new URL(String(input)).pathname === '/functions/v1/media-storage-gateway'
        ? Promise.resolve(Response.json({ mode: 'supabase_fallback' })) : fetch(input, init)
    },
  });
}

test('map metadata is scoped to the chosen activity and omits template contents', async () => {
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/rest/v1/event_maps');
    assert.equal(url.searchParams.get('team_id'), 'eq.team');
    assert.equal(url.searchParams.get('event_id'), 'eq.event');
    assert.equal(url.searchParams.get('select'), 'id,name,event_day,template_version_id,hall:halls(id,name,venue:venues(id,name)),template:template_versions(version)');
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

test('the default map uses natural title order within the selected day', () => {
  const maps = [
    { id: 'ten', name: '10地图', event_day: '2026-11-14', hall: null, template: null },
    { id: 'one', name: '1地图', event_day: '2026-11-15', hall: null, template: null },
    { id: 'two', name: '2地图', event_day: '2026-11-14', hall: null, template: null },
  ];
  assert.equal(defaultEventMap(maps, '2026-11-14')?.id, 'two');
  assert.equal(defaultEventMap(maps, '2026-11-15')?.id, 'one');
});

test('5,300 booths arrive in one authorized RPC response', async () => {
  const rows = Array.from({ length: 5300 }, (_, i) => ({ id: String(i), code: 'A'+i, geometry: { x: 0,y: 0,width: 1,height: 1 } }));
  let calls = 0;
  const client = clientWith(async (input, init) => {
    calls++;
    assert.equal(new URL(String(input)).pathname, '/rest/v1/rpc/list_event_map_booths');
    assert.deepEqual(JSON.parse(String(init?.body)), { p_team_id: 'team', p_event_id: 'event', p_map_id: 'map' });
    return Response.json(rows);
  });
  assert.deepEqual(await loadEventBooths(client, 'team', 'event', 'map', new AbortController().signal), rows);
  assert.equal(calls, 1);
  const denied = clientWith(async () => Response.json({ code: '42501' }, { status: 403 }));
  await assert.rejects(loadEventBooths(denied, 'team', 'event', 'map', new AbortController().signal), FieldMapUnavailableError);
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

test('a duplicate private upload can resume the same map replacement request', async () => {
  const requests: string[] = [];
  const templateId = '00000000-0000-4000-8000-000000000005';
  const expectedVersionId = '00000000-0000-4000-8000-000000000006';
  const expectedUserId = '00000000-0000-4000-8000-000000000007';
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.pathname.startsWith('/storage/v1/')) {
      assert.equal(init?.method, 'POST');
      return Response.json({ statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }, { status: 409 });
    }
    const payload = JSON.parse(String(init?.body));
    assert.deepEqual(payload, { p_team_id: scope.teamId, p_event_id: scope.eventId, p_map_id: scope.mapId, p_template_id: templateId,
      p_template_revision: 3, p_expected_version_id: expectedVersionId, p_operation_id: operationId });
    return Response.json({ id: scope.mapId, hall_id: 'hall', booth_count: 2, revision: '1' });
  });
  Object.defineProperty(client, 'auth', { value: { getSession: async () => ({
    data: { session: { user: { id: expectedUserId, is_anonymous: false }, access_token: 'member-token' } }, error: null,
  }) } });
  const applied = await replaceEventMap(client, { ...scope, operationId, expectedVersionId, expectedUserId, templateId, templateRevision: 3,
    image: { name: '会场.png', width: 800, height: 400, blob: new Blob(['image'], { type: 'image/png' }) } }, new AbortController().signal);
  assert.equal(applied.id, scope.mapId);
  assert.deepEqual(requests, [`/storage/v1/object/stallrun-event-maps/${path}`, '/rest/v1/rpc/replace_event_map']);
});

function appliedFieldClient(background: unknown, zoomRule?: unknown, labelSettings?: { label_style?: unknown; cell_label_styles?: unknown }) {
  const imageRequests: string[] = [];
  const units = generateBoothUnits(file.cells, file.numbering);
  const client = clientWith(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/rpc/get_event_field_map')) {
      return Response.json({ code: 'PGRST202', message: 'Not deployed in legacy test' }, { status: 404 });
    }
    if (url.pathname.startsWith('/storage/v1/')) {
      imageRequests.push(url.pathname);
      assert.equal(init?.cache, 'no-store');
      return new Response('pinned image', { headers: { 'Content-Type': 'image/png' } });
    }
    if (url.pathname.endsWith('/rpc/list_event_map_booths')) {
      return reply(units.map(unit => ({ id: unit.id, code: unit.code, geometry: unit.hitArea })), units.length);
    }
    assert.equal(url.pathname, '/rest/v1/event_maps');
    const select = url.searchParams.get('select');
    if (select === 'template_version_id') return Response.json([{ template_version_id: 'version' }]);
    assert.ok(select?.includes('zoom_rule:template_snapshot->zoomRule'));
    assert.ok(select?.includes('label_style:template_snapshot->labelStyle'));
    assert.ok(select?.includes('cell_label_styles:template_snapshot->cellLabelStyles'));
    return Response.json([{ id: scope.mapId, hall_id: 'hall', name: file.name, event_day: '2026-11-12', created_at: '2026-11-06T01:00:00+00:00',
      template_version_id: 'version', template: { template_id: 'template' }, event: { name: '活动' }, hall: { name: '东厅', venue: null },
      schema_version: 1, rules: file.numbering, units, background, zoom_rule: zoomRule, ...labelSettings }]);
  });
  return { client, imageRequests };
}

test('the field map reads its saved zoom even without a background and tolerates legacy snapshots', async () => {
  const rule = { mode: 'percent', percent: 175 };
  for (const [zoomRule, expected] of [[rule, rule], [undefined, undefined], [null, undefined], [{ mode: 'height', percent: 401 }, undefined]]) {
    const { client, imageRequests } = appliedFieldClient({}, zoomRule);
    const result = await loadEventFieldMap(client, scope, new AbortController().signal);
    assert.deepEqual(result.map.zoomRule, expected);
    assert.equal(result.map.labelStyle, undefined);
    assert.equal(result.map.cellLabelStyles, undefined);
    assert.equal(result.background, undefined);
    assert.deepEqual(imageRequests, []);
  }
});

test('the applied map reads pinned display metadata and can skip downloading the background', async () => {
  const labelStyle = { mode: 'auto', showPrefix: true, fontScale: 1.25, splitZoom: 2.5 };
  const { client, imageRequests } = appliedFieldClient({ ...file.background, path }, undefined, {
    label_style: labelStyle, cell_label_styles: { cell: { showPrefix: false }, invalid: { splitZoom: 3 } },
  });
  const result = await loadEventFieldMap(client, scope, new AbortController().signal, false);
  assert.deepEqual(result.map.labelStyle, labelStyle);
  assert.deepEqual(result.map.cellLabelStyles, { cell: { showPrefix: false } });
  assert.deepEqual(result.map.units, generateBoothUnits(file.cells, file.numbering));
  assert.deepEqual(result.background, file.background);
  assert.equal(result.image, undefined);
  assert.deepEqual(imageRequests, []);
});

test('an applied map reads the exact pinned private image without exposing storage metadata to the canvas', async () => {
  for (const context of ['template', scope.eventId]) {
    const pinnedPath = `${operationId}/${scope.teamId}/${context}/${'a'.repeat(64)}`;
    const { client, imageRequests } = appliedFieldClient({ ...file.background, bucket: 'stallrun-map-drafts', path: pinnedPath });
    const result = await loadEventFieldMap(client, scope, new AbortController().signal);
    assert.deepEqual(imageRequests, [`/storage/v1/object/stallrun-map-drafts/${pinnedPath}`]);
    assert.deepEqual(result.background, file.background);
    assert.equal(await result.image?.text(), 'pinned image');
    assert.deepEqual(result.map.units.map(unit => unit.code), ['A-01a', 'A-01b']);
  }
});

test('invalid background references never dispatch a field image request', async () => {
  for (const reference of [
    { bucket: 'other-bucket', path },
    { bucket: 'stallrun-map-drafts', path },
    { bucket: 'stallrun-map-drafts', path: `${operationId}/${scope.mapId}/template/${'a'.repeat(64)}` },
    { bucket: 'stallrun-map-drafts', path: `${operationId}/${scope.teamId}/${scope.mapId}/${'a'.repeat(64)}` },
    { bucket: 'stallrun-map-drafts', path: `${operationId}/${scope.teamId}/template/bad-hash` },
  ]) {
    const { client, imageRequests } = appliedFieldClient({ ...file.background, ...reference });
    await assert.rejects(loadEventFieldMap(client, scope, new AbortController().signal), /无法识别.*地图.*格式/u);
    assert.deepEqual(imageRequests, []);
  }
});

test('field links preserve the target task and notification view within a valid activity route', () => {
  const taskId = '12345678-1234-1234-1234-123456789abc';
  const target = { ...scope, taskId, view: 'deferred' as const };
  assert.deepEqual(eventFieldLocation(eventFieldHash(target)), target);
  assert.deepEqual(eventFieldLocation(eventFieldHash({ ...scope, view: 'chat' })), { ...scope, view: 'chat' });
  const chat = { ...scope, view: 'chat' as const, chatRoomId: taskId };
  assert.deepEqual(eventFieldLocation(eventFieldHash(chat)), chat);
  const booth = { ...scope, taskId, taskReferenceKind: 'booth' as const };
  assert.deepEqual(eventFieldLocation(eventFieldHash(booth)), booth);
  assert.equal(eventFieldLocation(eventFieldHash(scope) + '?ref=booth'), null);
  assert.equal(eventFieldLocation(eventFieldHash(booth) + '&ref=booth'), null);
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
    if (url.pathname.endsWith('/rpc/get_event_field_map')) {
      return Response.json({ code: 'PGRST202', message: 'Not deployed in legacy test' }, { status: 404 });
    }
    if (url.pathname.startsWith('/storage/v1/')) {
      assert.equal(url.pathname, `/storage/v1/object/stallrun-event-maps/${path}`);
      assert.equal(init?.cache, 'no-store');
      return new Response('test image', { headers: { 'Content-Type': 'image/png' } });
    }
    if (url.pathname.endsWith('/event_maps')) {
      assert.equal(url.searchParams.get('team_id'), `eq.${scope.teamId}`);
      assert.equal(url.searchParams.get('event_id'), `eq.${scope.eventId}`);
      assert.equal(url.searchParams.get('id'), `eq.${scope.mapId}`);
      if (url.searchParams.get('select') === 'template_version_id') return Response.json([{ template_version_id: 'current-version' }]);
      const version = ++detailReads === 1 ? 'previous-version' : 'current-version';
      return Response.json([{ id: scope.mapId, hall_id: 'hall', name: file.name, event_day: '2026-11-12', created_at: '2026-11-06T01:00:00+00:00',
        template_version_id: version, template: { template_id: 'template' }, event: { name: '测试活动' }, hall: { name: '东厅', venue: { name: '测试会场' } },
        schema_version: 1, rules: file.numbering, units: generateBoothUnits(file.cells, file.numbering), background: { ...file.background, path } }]);
    }
    assert.equal(url.pathname, '/rest/v1/rpc/list_event_map_booths');
    assert.deepEqual(JSON.parse(String(init?.body)), { p_team_id: scope.teamId, p_event_id: scope.eventId, p_map_id: scope.mapId });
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

test('map replacement preview and execution surface clear timeout errors on SQLSTATE 57014', async () => {
  const templateId = '00000000-0000-4000-8000-000000000005';
  const expectedVersionId = '00000000-0000-4000-8000-000000000006';
  const expectedUserId = '00000000-0000-4000-8000-000000000007';
  const client = clientWith(async () => Response.json({ code: '57014', message: 'canceling statement due to statement timeout' }, { status: 500 }));
  Object.defineProperty(client, 'auth', { value: { getSession: async () => ({
    data: { session: { user: { id: expectedUserId, is_anonymous: false }, access_token: 'member-token' } }, error: null,
  }) } });
  const signal = new AbortController().signal;
  await assert.rejects(
    previewEventMapReplacement(client, { ...scope, templateId, templateRevision: 2, expectedUserId }, signal),
    /核对大型地图匹配超时/,
  );
  await assert.rejects(
    replaceEventMap(client, { ...scope, templateId, templateRevision: 2, expectedUserId, expectedVersionId, operationId, reuseDraftBackground: true }, signal),
    /更换大型地图超时/,
  );
});
