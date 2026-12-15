import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createMapWorkbenchExtraActions } from '../src/components/map-workbench/mapWorkbenchExtras.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import type { EventMapHallConfiguration } from '../src/lib/map-management.ts';
import { loadMultiDayBoothConflicts, summarizeHallMultiDayCoverage } from '../src/lib/map-multiday.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

const id = (n: number) => 'abcdef00-0000-4000-8000-' + String(n).padStart(12, '0');
const teamId = id(1), eventId = id(2), userId = id(3);
const days = [{ date: '2026-12-29', number: 1 }, { date: '2026-12-30', number: 2 }];
const hall = { id: id(4), name: '東', venue_id: id(5) };
const file: MapTemplateFile = {
  name: '東', format: MAP_TEMPLATE_FILE_FORMAT, numbering: { format: 'hyphenated', numberWidth: 2 },
  cells: [{ id: 'cell', prefix: 'A', number: 1, split: 'single', geometry: { x: 0, y: 0, width: 1, height: 1 } }],
};
const source = { id: id(6), teamId, eventId, hallId: hall.id, revision: 1, file } as CloudMapDraft;
const maps: EventMapRow[] = days.map((day, i) => ({
  id: id(10 + i), template_version_id: id(20 + i), event_day: day.date,
  name: '東', hall: { ...hall, venue: null }, template: { version: 1 },
}));
const configurations: EventMapHallConfiguration[] = maps.map((map, i) => ({
  teamId, eventId, hall, venue: { id: hall.venue_id, name: '會場' }, configurationRevision: 1,
  updatedAt: '2026-12-15T12:00:00Z', eventDay: days[i].date, publishedMapId: map.id, publishedDraftRevision: 1,
  draft: { ...source, id: id(30 + i), file: {
    ...file, cells: file.cells.map(cell => ({ ...cell, geometry: { x: i / 2, y: 0, width: 0.5, height: 1 } })),
  } },
}));

type SaveArgs = { p_expected_revision: number; p_draft_id: string; p_file: MapTemplateFile;
  p_location: CloudMapDraft['location'] | null; p_image_hash: string | null; p_image_path: string | null };

function actionsFor(options: { failRead?: boolean; joined?: boolean; binding?: 'relocated' | 'archived' | 'cleared';
  preview?: 'blocked' | 'concurrent-edit' | 'unknown-publication'; original?: CloudMapDraft } = {}) {
  const calls: string[] = [];
  const saves: SaveArgs[] = [];
  let revision = options.original?.revision ?? 1;
  let currentName = options.original?.file.name;
  let refreshes = 0;
  const targetMap = options.joined ? { ...maps[1], id: id(41), template_version_id: id(42) } : maps[1];
  const pair = { id: id(83), code: 'A-01·02', boothIds: [id(81), id(82)], boothCodes: ['A-01', 'A-02'], hasTasks: true };
  const booths = options.joined
    ? [[id(81), 'A-01', 'A', 1, '', 'ab'], [id(82), 'A-02', 'A', 2, '', 'ab']]
    : [[id(80), 'Z-99', 'Z', 99, '', 'z']];
  const rest = createClient('https://fixture.test', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input)), params = url.searchParams;
      assert.equal(url.pathname, '/rest/v1/event_booths');
      assert.equal(params.get('team_id'), 'eq.' + teamId);
      assert.equal(params.get('event_id'), 'eq.' + eventId);
      assert.equal(params.get('event_map_id'), 'in.(' + targetMap.id + ')');
      assert.equal(params.get('is_current_unit'), 'eq.true');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer token');
      let data: object[] = [];
      if (params.get('select') === 'id,requests:source_requests!inner(event_booth_id)') {
        assert.equal(params.get('requests.limit'), '1');
        if (options.binding === 'archived' || options.binding === 'relocated') {
          data = [{ id: id(80), requests: [{ event_booth_id: id(80) }] }];
        }
      } else {
        assert.equal(params.get('select'), 'id');
        assert.equal(params.get('info_url_cleared'), 'eq.true');
        if (options.binding === 'cleared') data = [{ id: id(80) }];
      }
      return Response.json(data, { headers: { 'Content-Range': data.length ? '0-0/1' : '*/0' } });
    } },
  });
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'token' } } }) },
    from: rest.from.bind(rest),
    rpc(name: string, args: { p_map_ids?: string[] } & SaveArgs) {
      calls.push(name);
      return {
        setHeader() { return this; },
        async abortSignal() {
          if (name === 'task_entry_catalog_sparse') {
            if (options.failRead) return { error: { message: 'service unavailable', code: '503' } };
            return { data: { canAdd: true, customers: [], days: days.map(d => d.date), halls: [{
              id: hall.id, day: days[1].date, name: hall.name, venueName: '會場',
              mapId: targetMap.id, templateVersionId: targetMap.template_version_id, boothCount: booths.length,
              numbering: file.numbering, activeBooths: booths.map(([boothId]) => options.joined
                ? { id: boothId, hasIndependentTasks: false, joinedBooth: pair } : { id: boothId, hasIndependentTasks: !options.binding }),
            }, {
              id: id(60), day: days[1].date, mapId: id(61), templateVersionId: id(62),
              boothCount: 2000, numbering: file.numbering, activeBooths: [],
            }] } };
          }
          if (name === 'get_event_map_booth_dictionary') {
            assert.deepEqual(args.p_map_ids, [targetMap.id]);
            return { data: [{ mapId: targetMap.id, templateVersionId: targetMap.template_version_id, booths }] };
          }
          if (options.preview && name === 'save_map_draft') {
            saves.push(args);
            if (args.p_expected_revision !== revision) return { error: { code: '40001' } };
            revision++;
            currentName = args.p_file.name;
            const stamp = '2026-12-15T12:00:00Z';
            return { data: { id: args.p_draft_id, revision, team_id: teamId, event_id: eventId,
              file: args.p_file, location: args.p_location, hall_id: args.p_location?.hallId ?? null,
              venue_id: args.p_location?.venueId ?? null, image_hash: args.p_image_hash, image_path: args.p_image_path,
              saved_at: stamp, created_at: stamp, saved_by: userId, created_by: userId,
              source_template_id: null, source_template_revision: null, source_applied_at: null } };
          }
          if (options.preview && name === 'preview_event_map_replacement') {
            if (options.preview === 'concurrent-edit') { revision++; currentName = '另一位编辑的草稿'; }
            return { data: { template_version_id: targetMap.template_version_id, matched_count: 1, booth_count: 1,
              blocked: options.preview === 'unknown-publication' ? [] : ['Z-99'] } };
          }
          if (options.preview === 'unknown-publication' && name === 'replace_event_map') throw new Error('connection lost');
          throw new Error('Unexpected write: ' + name);
        },
      };
    },
  };
  const scope = { userId, teamId, eventId, localScope: 'test' };
  type Options = Parameters<typeof createMapWorkbenchExtraActions>[0];
  const actions = createMapWorkbenchExtraActions({
    client, teamId, userId, eventId, canApplyActivity: true, dirty: false,
    directory: {
      configurations: options.original ? [{ ...configurations[1], draft: options.original }] : configurations,
      activityMaps: maps, venues: [{ id: hall.venue_id, name: '會場' }], halls: [hall],
      capabilities: { canEditTemplates: true }, ensureFullCloudDraft: async (draft: CloudMapDraft) => draft,
      setDrafts() {}, setLoadAttempt() { refreshes++; }, activityDay: days[0].date,
    },
    operations: {
      activityCloudScope: scope, templateCloudScope: { ...scope, eventId: null },
      stableManagementOperation: () => id(90 + saves.length), managementAttempts: { current: new Map() },
      managementMutation: (fn: (signal: AbortSignal) => Promise<unknown>) => fn(new AbortController().signal),
    },
  } as unknown as Options);
  return { actions, calls, saves, getName: () => currentName, refreshes: () => refreshes,
    targetMap, scope: { client, eventId, userId, teamId } as unknown as TaskManagementScope };
}

for (const binding of ['relocated', 'archived', 'cleared'] as const) {
  test('sync keeps an original booth protected by ' + binding + ' data without active tasks', async () => {
    const { actions } = actionsFor({ binding });
    const result = await actions.syncActivityMapAcrossDays(source, hall, [days[1]]);
    assert.deepEqual(result, { ok: false,
      conflicts: [{ day: days[1].date, dayNumber: 2, mapId: maps[1].id, blocked: ['Z-99'] }],
    });
  });
}

for (const flow of ['sync', 'apply'] as const) {
  const run = (actions: ReturnType<typeof actionsFor>['actions']) => flow === 'sync'
    ? actions.syncActivityMapAcrossDays(source, hall, [days[1]])
    : actions.applyTemplateMultiDay({ ...source, hallId: undefined, eventId: null }, hall, [days[1]]);

  test(flow + ' resolves id-only sparse metadata before writing any draft', async () => {
    const { actions, calls } = actionsFor();
    assert.deepEqual(await run(actions), {
      ok: false, conflicts: [{ day: days[1].date, dayNumber: 2, mapId: maps[1].id, blocked: ['Z-99'] }],
    });
    assert.ok(calls.every(name => ['task_entry_catalog_sparse', 'get_event_map_booth_dictionary'].includes(name)));
  });

  test(flow + ' preserves target drafts and template assignment when the catalog read fails', async () => {
    const { actions, calls } = actionsFor({ failRead: true });
    await assert.rejects(run(actions), /读取/);
    assert.deepEqual(calls, ['task_entry_catalog_sparse']);
  });
}

test('distinct published versions do not become universal when the content hashes are unavailable', () => {
  const options = { days, hallId: hall.id, configurations, publishedMaps: maps };
  assert.equal(summarizeHallMultiDayCoverage(options).status, 'per_day');
  assert.equal(summarizeHallMultiDayCoverage({ ...options,
    contentHashes: new Map(maps.map(map => [map.id, 'identical-hash'])),
  }).status, 'universal');
});

test('joined increment booths tolerate formatting changes but must remain halves of one cell', async () => {
  const { scope, targetMap } = actionsFor({ joined: true });
  const candidate: MapTemplateFile = { ...file,
    numbering: { format: 'compact', numberWidth: 3, splitNumbering: 'increment' },
    cells: [{ ...file.cells[0], split: 'double', splitDirection: 'horizontal' }],
  };
  const verify = (next: MapTemplateFile) => loadMultiDayBoothConflicts(scope, next, hall.id, [days[1]],
    [targetMap], new AbortController().signal);
  assert.deepEqual(await verify(candidate), []);
  const separated = [1, 2].map((number, i) => ({
    ...file.cells[0], number, id: 'cell-' + number, geometry: { x: i / 2, y: 0, width: 0.5, height: 1 },
  }));
  assert.deepEqual(await verify({ ...candidate, cells: separated }), [
    { day: days[1].date, dayNumber: 2, mapId: targetMap.id, blocked: ['A-01', 'A-02'] },
  ]);
});

for (const preview of ['blocked', 'concurrent-edit', 'unknown-publication'] as const) {
  test('target draft restoration after authoritative preview: ' + preview, async () => {
    const original: CloudMapDraft = { ...source, id: id(77), revision: 7,
      location: { venueId: hall.venue_id, venueName: '會場', hallId: hall.id, hallName: '東' },
      file: { ...file, name: '本日未发布的草稿', background: { name: 'old.png', width: 8, height: 8, opacity: 0.5 } },
      imageHash: 'c'.repeat(64), imagePath: [teamId, teamId, eventId, 'c'.repeat(64)].join('/'),
    };
    const changed = { ...source, file: { ...file, name: '跨日同步版本',
      cells: [{ ...file.cells[0], prefix: 'Z', number: 99 }] } };
    const fix = actionsFor({ preview, original });
    const run = fix.actions.syncActivityMapAcrossDays(changed, hall, [days[1]]);
    if (preview === 'unknown-publication') {
      await assert.rejects(run);
      assert.ok(fix.calls.includes('replace_event_map'));
      assert.equal(fix.saves.length, 1);
      assert.equal(fix.getName(), changed.file.name);
    } else {
      if (preview === 'blocked') {
        const result = await run;
        assert.equal(result.ok, false);
        assert.equal(fix.getName(), original.file.name);
      } else {
        await assert.rejects(run, /已保留.*最新修改/);
        assert.equal(fix.getName(), '另一位编辑的草稿');
      }
      assert.equal(fix.calls.includes('replace_event_map'), false);
      assert.deepEqual(fix.saves.map(save => save.p_expected_revision), [7, 8]);
      assert.deepEqual(fix.saves[1].p_file, original.file);
      assert.deepEqual(fix.saves[1].p_location, original.location);
      assert.equal(fix.saves[1].p_image_hash, original.imageHash);
      assert.equal(fix.saves[1].p_image_path, original.imagePath);
    }
    assert.equal(fix.refreshes(), 1);
  });
}
