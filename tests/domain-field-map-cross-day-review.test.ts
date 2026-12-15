import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createMemoryEventMapGeometryCacheStore, FieldMapUnavailableError, loadEventFieldMap, loadEventMaps, type EventMapRow } from '../src/lib/event-maps.ts';
import { resetBoothDictionaryCache } from '../src/lib/map-booth-dictionary-cache.ts';

const days = ['2026-12-29', '2026-12-30', '2026-12-31'];
const directory = days.map((day, i) => ({
  id: `map-${i}`, name: `Map ${i}`, created_at: `${day}T00:00:00.000Z`, event_day: day,
  template_version_id: `version-${i}`, template_content_hash: (i === 2 ? 'b' : 'a').repeat(64),
  template: { version: 1, template_id: `template-${i}` }, event: { name: 'C109' },
  hall: { id: 'hall', name: 'East', venue: { id: 'venue', name: 'Big Sight' } },
}));
const signal = new AbortController().signal;
const scope = { teamId: 'team', eventId: 'event' };

function fixture(dictionaryState: 'current' | 'revoked' | 'republished' = 'current') {
  const fullReads: string[] = [];
  const dictionaryReads: string[][] = [];
  const cacheStore = createMemoryEventMapGeometryCacheStore();
  const client = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/event_maps')) {
        const projection = url.searchParams.get('select')!;
        assert.match(projection, /template_content_hash/);
        assert.doesNotMatch(projection, /template_snapshot|\bunits\b/);
        return Response.json(directory, { headers: { 'content-range': '0-2/3' } });
      }
      const args = JSON.parse(String(init?.body));
      if (url.pathname.endsWith('/get_event_map_booth_dictionary')) {
        dictionaryReads.push(args.p_map_ids);
        if (dictionaryState === 'revoked') return Response.json({ code: '42501', message: 'Access revoked' }, { status: 403 });
        const [id] = args.p_map_ids;
        const row = directory.find(map => map.id === id)!;
        return Response.json([{ mapId: id, templateVersionId: dictionaryState === 'republished' ? 'new-version' : row.template_version_id,
          booths: [[`booth-${id}`, 'A-01', 'A', 1, '', 'cell']] }]);
      }
      assert.ok(url.pathname.endsWith('/get_event_field_map'));
      const row = directory.find(map => map.id === args.p_map_id)!;
      fullReads.push(row.id);
      return Response.json({ ...row, hall_id: 'hall', event_name: 'C109', hall_name: 'East',
        template_version_id: dictionaryState === 'republished' && row.id === 'map-1' ? 'new-version' : row.template_version_id,
        template_id: row.template.template_id, rules: { format: 'hyphenated', numberWidth: 2 },
        schema_version: 1, units_complete: true, background: {},
        units: [{ id: `booth-${row.id}`, code: 'A-01', prefix: 'A', number: 1, suffix: '', cellId: 'cell',
          hitArea: { x: row.id === 'map-2' ? 0.5 : 0.1, y: 0.1, width: 0.2, height: 0.2 } }] });
    } },
  });
  const load = (index: number, rows: EventMapRow[] = directory) => loadEventFieldMap(
    client, { ...scope, mapId: directory[index].id }, signal, false, 'user', {
      cacheStore, expectedTemplateVersionId: directory[index].template_version_id, fieldDirectory: rows,
    });
  return { fullReads, dictionaryReads, client, load };
}

test('field navigation reuses equal published contents across distinct versions without warming the task editor', async () => {
  await resetBoothDictionaryCache();
  const { client, fullReads, dictionaryReads, load } = fixture();
  const rows = await loadEventMaps(client, scope.teamId, scope.eventId, signal, true);
  const first = await load(0, rows);
  const second = await load(1, rows);
  assert.deepEqual(fullReads, ['map-0']);
  assert.deepEqual(dictionaryReads, [['map-1']]);
  assert.deepEqual(second.map.units, [{ ...first.map.units[0], id: 'booth-map-1' }]);
  assert.equal(second.map.templateVersionId, 'version-1');
  assert.equal(second.map.templateId, 'template-1');
  assert.equal(second.map.createdAt, directory[1].created_at);
  assert.equal(second.eventDay, days[1]);
  await load(1, rows);
  const different = await load(2, rows);
  assert.deepEqual(fullReads, ['map-0', 'map-2']);
  assert.deepEqual(dictionaryReads, [['map-1']]);
  assert.notDeepEqual(different.map.units[0].hitArea, first.map.units[0].hitArea);
});

test('field navigation rejects loss of target day access before assembling a cached sibling', async () => {
  await resetBoothDictionaryCache();
  const { load, fullReads } = fixture('revoked');
  await load(0);
  await assert.rejects(load(1), FieldMapUnavailableError);
  assert.deepEqual(fullReads, ['map-0']);
});

test('a day republished after reading the directory loads its new authoritative map', async () => {
  await resetBoothDictionaryCache();
  const { load, fullReads, dictionaryReads } = fixture('republished');
  await load(0);
  const current = await load(1);
  assert.deepEqual(fullReads, ['map-0', 'map-1']);
  assert.deepEqual(dictionaryReads, [['map-1']]);
  assert.equal(current.map.templateVersionId, 'new-version');
});
