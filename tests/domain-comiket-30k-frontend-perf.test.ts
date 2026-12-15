import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as entry from '../src/lib/task-entry.ts';
import * as lookup from '../src/lib/task-entry-booth.ts';
import * as grouping from '../src/lib/task-management-adaptive.ts';
import { createTaskRefreshCoordinator } from '../src/lib/booth-management.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import type { ManagedTask, TaskManagementScope } from '../src/lib/task-management.ts';

const days = ['2026-12-28', '2026-12-29', '2026-12-30'];
const halls = Array.from({ length: 15 }, (_, h): entry.TaskEntryHall => {
  const prefix = String.fromCharCode(65 + h);
  return {
    id: 'h' + h, mapId: 'm' + h, name: 'Hall ' + h, venueName: '東', day: days[Math.floor(h / 5)],
    booths: Array.from({ length: 2000 }, (_, i): entry.TaskEntryBooth => {
      const number = Math.floor(i / 2) + 1;
      const suffix = i % 2 ? 'b' : 'a';
      const id = h + '/' + i;
      return { id, code: prefix + '-' + String(number).padStart(3, '0') + suffix, prefix, number,
        suffix, cellId: prefix + number, boothName: i === 1999 ? '青空工房' + prefix : null,
        hasIndependentTasks: false, existingProducts: [] };
    }),
  };
});
const tasks = Array.from({ length: 400 }, (_, i) => {
  const hall = halls[i % halls.length];
  const a = hall.booths[2 * i], b = hall.booths[2 * i + 1];
  const joined = i % 10 === 0;
  const id = joined ? 'joined' + i : a.id;
  const code = joined ? a.code + 'b' : a.code;
  if (joined) a.joinedBooth = b.joinedBooth = {
    id, code, boothIds: [a.id, b.id], boothCodes: [a.code, b.code], hasTasks: true,
  };
  else a.hasIndependentTasks = true;
  return { row: { taskId: String(i), eventBoothId: id, eventMapId: hall.mapId, boothCode: code,
    ...(joined && { joinedBoothIds: [a.id, b.id], joinedBoothCodes: [a.code, b.code] }),
    eventDay: hall.day, venueName: hall.venueName, hallName: hall.name, itemName: '誌' + i,
    customerName: '顧客' + i, boothIsMapped: true }, state: { resultStatus: 'not_recorded' } } as ManagedTask;
});
const catalog: entry.TaskEntryCatalog = { days, halls, customers: tasks.map(t => t.row.customerName), canAdd: true };
const all = halls.flatMap(hall => hall.booths);
const component = (name: string) => readFileSync(new URL('../src/components/' + name + '.tsx', import.meta.url), 'utf8');
const signal = new AbortController().signal;

test('30,000 booths / 400 tasks: a regroup takes less than 15 ms on each layout', t => {
  assert.equal(all.length, 30000);
  grouping.buildAdaptiveTaskGroups(tasks, halls, true);
  const start = performance.now();
  const groups = grouping.buildAdaptiveTaskGroups([...tasks], halls, true);
  const elapsed = performance.now() - start;
  t.diagnostic('adaptive ' + elapsed.toFixed(3) + ' ms');
  assert.equal(groups.flatMap(day => day.halls).reduce((sum, h) => sum + h.count, 0), 400);
  assert.ok(elapsed < 15, String(elapsed));
  grouping.buildDesktopTaskGroups(tasks, halls, true);
  const desktopStart = performance.now();
  const desktop = grouping.buildDesktopTaskGroups([...tasks], halls, true);
  const desktopElapsed = performance.now() - desktopStart;
  t.diagnostic('desktop ' + desktopElapsed.toFixed(3) + ' ms');
  assert.equal(desktop.taskGroups.size, 400);
  assert.ok(desktopElapsed < 15, String(desktopElapsed));
});

test('desktop shares one group result with collapse controls and rendering', () => {
  const page = component('TaskManagementPage');
  assert.equal(page.match(/buildDesktopTaskGroups\(/g)?.length, 1);
  assert.match(page, /groups=\{desktopGroups\}/);
  assert.match(page, /collectDesktopCollapsibleGroups\(desktopGroups/);
  assert.match(component('TaskManagementGroups'), /groups \?\? buildDesktopTaskGroups\(/);
});

test('30,000 booths: each indexed keystroke takes less than 3 ms', t => {
  for (const warm of ['A-001ab', 'O', 'Ｏ－９９９ｂ', '998', '青空工房o']) lookup.taskEntryBoothCandidates(all, warm);
  for (const query of ['O', 'Ｏ－９９９ｂ', '998', '青空工房o']) {
    const start = performance.now();
    const result = lookup.taskEntryBoothCandidates(all, query);
    const elapsed = performance.now() - start;
    t.diagnostic(query + ' ' + elapsed.toFixed(3) + ' ms');
    assert.ok(elapsed < 3, query + ' ' + elapsed);
    assert.ok(result.suggestions.length > 0);
    if (query === 'Ｏ－９９９ｂ') assert.equal(result.match?.id, '14/1997');
    if (query === '青空工房o') assert.equal(result.suggestions[0].id, '14/1999');
    if (query === '998') assert.ok(result.suggestions.every(b => b.number === 998));
    if (query === 'O') assert.equal(result.suggestions[0].prefix, 'O');
  }
  assert.equal(lookup.taskEntryBoothCandidates(all, 'A001ab').joined?.right.id, '0/1');
});

test('continuous first orders, edits, joined first order, day move, deletion and realtime echoes never reload catalog', async t => {
  let network = 0, revision = 10;
  let current = catalog, previous = tasks, next = tasks;
  const coordinator = createTaskRefreshCoordinator({
    catalogFromTasks: true,
    isCatalogUiActive: () => true,
    async loadCatalog() { network++; },
    async loadTasks() {
      current = entry.patchTaskEntryCatalog(current, previous, next);
      previous = next;
      return String(revision);
    },
  });
  await coordinator.ensureCatalogFresh();
  assert.equal(network, 1);
  network = 0;
  async function commit(rows: ManagedTask[]) {
    next = rows;
    ++revision;
    await coordinator.afterSave({ catalogAffected: true, revision: String(revision) });
    await coordinator.onRealtimeEvent(String(revision));
    await coordinator.ensureCatalogFresh();
    assert.equal(network, 0);
  }
  const a = halls[14].booths[1800], b = halls[14].booths[1801], other = halls[14].booths[1802];
  const read = (id: string) => lookup.catalogLookupIndex(current).byId.get(id)!.booth;
  assert.equal(read(other.id), other);
  const fresh = { ...tasks[1], row: { ...tasks[1].row, eventMapId: 'm14', eventDay: days[2],
    eventBoothId: other.id, taskId: 'new', boothCode: other.code, customerName: '小夏', itemName: '本' } };
  await commit([...tasks, fresh]);
  assert.notEqual(current, catalog);
  assert.notEqual(current.halls, halls);
  assert.notEqual(current.halls[14], halls[14]);
  assert.notEqual(current.halls[14].booths, halls[14].booths);
  assert.equal(current.halls[0], halls[0]);
  assert.equal(current.halls.flatMap(h => h.booths).filter((booth, i) => booth === all[i]).length, 29999);
  assert.equal(other.hasIndependentTasks, false);
  assert.equal(read(other.id).hasIndependentTasks, true);
  assert.ok(current.customers.includes('小夏'));
  assert.equal(read(other.id).existingProducts?.[0].name, '本');
  const second = { ...fresh, row: { ...fresh.row, taskId: 'second', itemName: '卡' } };
  await commit([...previous, second]);
  assert.equal(read(other.id).existingProducts?.length, 2);
  const edited = { ...fresh, row: { ...fresh.row, boothName: '星夜工房', boothInfoUrl: 'https://example.org/',
    catalogImages: [{ url: '', alt: '品書', path: 'img' }], boothTaskNote: { text: '西口', version: '2', images: [] },
    itemName: '畫集', referenceUnitPriceMinor: 1200, customerName: '小雪' } };
  await commit([...tasks, edited]);
  const visible = read(other.id);
  assert.equal(visible.boothURL, edited.row.boothInfoUrl);
  assert.equal(visible.boothInfoUrl, edited.row.boothInfoUrl);
  assert.deepEqual(visible.note, edited.row.boothTaskNote);
  assert.deepEqual(visible.catalogImages, edited.row.catalogImages);
  assert.equal(visible.existingProducts?.[0].referenceUnitPriceMinor, 1200);
  assert.equal(visible.existingProducts?.[0].name, '畫集');
  assert.ok(current.customers.includes('小雪'));
  assert.ok(current.customers.includes('小夏'));
  assert.equal(lookup.taskEntryBoothCandidates(current.halls[14].booths, '星夜').suggestions[0], visible);
  assert.equal(lookup.taskEntryBoothCandidates(current.halls[14].booths, other.code).match, visible);
  const joined: ManagedTask = { ...fresh, row: { ...fresh.row, taskId: 'pair', eventBoothId: 'pair-id',
    joinedBoothIds: [a.id, b.id], joinedBoothCodes: [a.code, b.code], boothCode: a.code + 'b', boothName: '月夜' } };
  await commit([...previous, joined]);
  assert.equal(read('pair-id'), read(a.id));
  assert.equal(read(b.id).joinedBooth?.boothName, '月夜');
  assert.equal(read(a.id).joinedBooth?.hasTasks, true);
  assert.equal(read(a.id).hasIndependentTasks, false);
  const moved = { ...edited, row: { ...edited.row, eventBoothId: '0/1802', eventMapId: 'm0', eventDay: days[0] } };
  await commit([...tasks, moved]);
  assert.equal(read('0/1802').hasIndependentTasks, true);
  assert.equal(read(other.id).hasIndependentTasks, false);
  assert.equal(read(b.id).joinedBooth?.hasTasks, false);
  await commit(tasks);
  assert.equal(read('0/1802').hasIndependentTasks, false);
  assert.deepEqual(read('0/1802').existingProducts, []);
  assert.ok(current.customers.includes('小雪'));
  t.diagnostic('catalog refetches ' + network);
  assert.match(component('TaskManagementPage'), /patchTaskEntryCatalog\(/);
  assert.match(component('TaskManagementPage'), /catalogFromTasks: true/);
  await coordinator.refreshCatalog();
  assert.equal(network, 1);
});

test('team customers survive their last task and new normalized names append once in encounter order', () => {
  const original = { ...catalog, customers: ['Zoe', tasks[1].row.customerName, 'Alice'] };
  const removed = entry.patchTaskEntryCatalog(original, [tasks[1]], []);
  assert.equal(removed.customers, original.customers);
  assert.ok(removed.customers.includes(tasks[1].row.customerName));
  const added = ['　小雪 ', ' alice ', '小雪', '  ', 'Bob', 'BOB'].map((customerName, i) => ({
    ...tasks[1], row: { ...tasks[1].row, taskId: 'added-' + i, customerName },
  }));
  const updated = entry.patchTaskEntryCatalog(removed, [], added);
  assert.deepEqual(updated.customers, ['Zoe', tasks[1].row.customerName, 'Alice', '小雪', 'Bob']);
  assert.deepEqual(original.customers, ['Zoe', tasks[1].row.customerName, 'Alice']);
  assert.equal(entry.patchTaskEntryCatalog(updated, added, [...added]).customers, updated.customers);
});

const sparseRpc = 'task_entry_catalog_sparse';
const dictRpc = 'get_event_map_booth_dictionary';
const fullRpc = 'task_entry_catalog';
const metaRpc = 'task_entry_booth_meta';
function stub(handler: (name: string, args: Record<string, unknown>) => unknown) {
  const calls: string[] = [];
  const userId = '00000000-0000-4000-8000-000000000123';
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'fixture' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push(name);
      const response = handler(name, args);
      return { setHeader() { return this; }, async abortSignal() { return response; } };
    },
  };
  return { calls, scope: { userId, client, eventId: 'event', teamId: 'team' } as unknown as TaskManagementScope };
}

function sparseFixture() {
  const maps = ['one', 'two'].map(mapId => ({ mapId, templateVersionId: 'v1', boothCount: 2,
    id: mapId, venueId: 'v', day: days[0], name: '東', venueName: '会場', canAdd: true, numbering: null,
    activeBooths: [{ id: mapId + 1, boothName: '青空', hasIndependentTasks: true, boothInfoUrl: null,
      boothURL: null, existingProducts: [], catalogImages: [] }] }));
  const sparse = { days, customers: ['夏'], canAdd: true, halls: maps };
  const batches: string[][] = [];
  function respond(name: string, args: Record<string, unknown>) {
    if (name === sparseRpc) return { data: structuredClone(sparse), error: null };
    assert.equal(name, dictRpc);
    const ids = args.p_map_ids as string[];
    batches.push(ids);
    return { data: ids.map(mapId => {
      const map = maps.find(m => m.mapId === mapId)!;
      return { mapId, templateVersionId: map.templateVersionId, booths: Array.from({ length: map.boothCount },
        (_, i) => [mapId + i, 'A-' + i, 'A', i, '', 'cell' + i]) };
    }), error: null };
  }
  return { maps, batches, respond };
}

test('sparse overlay, concurrent cold miss, hot hit, version eviction and booth count mismatch', async t => {
  const cache = await import('../src/lib/map-booth-dictionary-cache.ts');
  await cache.resetBoothDictionaryCache();
  const { respond, batches, maps } = sparseFixture();
  const { scope } = stub(respond);
  const load = () => entry.loadTaskEntryCatalog(scope, signal);
  const [initial] = await Promise.all([load(), load()]);
  assert.deepEqual(batches, [['one', 'two']]);
  assert.equal(initial.halls[0].booths[0].hasIndependentTasks, false);
  assert.equal(initial.halls[0].booths[1].boothName, '青空');
  maps[0].activeBooths[0].boothName = '雨';
  assert.equal((await load()).halls[0].booths[1].boothName, '雨');
  assert.equal(batches.length, 1);
  maps[1].templateVersionId = 'v2';
  await load();
  assert.deepEqual(batches[1], ['two']);
  assert.deepEqual(cache.boothDictionaryVersions().get('two'), 'v2');
  assert.equal(cache.boothDictionaryVersions().size, 2);
  maps[0].boothCount = 3;
  assert.equal((await load()).halls[0].booths.length, 3);
  assert.deepEqual(batches, [['one', 'two'], ['two'], ['one']]);
  t.diagnostic('dictionary batches ' + JSON.stringify(batches) + ', hot hit 0');
});

test('a transient version race recovers on the second sparse read without a full catalog', async () => {
  const cache = await import('../src/lib/map-booth-dictionary-cache.ts');
  await cache.resetBoothDictionaryCache();
  const { respond, maps } = sparseFixture();
  let n = 0;
  const { scope, calls } = stub((name, args) => {
    if (name === dictRpc && ++n === 1) {
      maps[0].templateVersionId = 'v2';
      maps[0].activeBooths[0].boothName = '新版';
    }
    return respond(name, args);
  });
  const result = await entry.loadTaskEntryCatalog(scope, signal);
  assert.deepEqual(calls, [sparseRpc, dictRpc, sparseRpc, dictRpc]);
  assert.equal(result.halls.length, 2);
  assert.equal(result.halls[0].templateVersionId, 'v2');
  assert.equal(result.halls[0].booths[1].boothName, '新版');
});

test('persistent version or count mismatch uses only the validated full catalog after one retry', async () => {
  const cache = await import('../src/lib/map-booth-dictionary-cache.ts');
  const full = { ...catalog, customers: ['完整目錄'], halls: [
    { ...halls[0], mapId: 'one', booths: [{ ...all[2], id: 'full-only', boothName: '完整社團' }] },
  ] };
  for (const mode of ['version', 'count', 'invalid-full']) {
    await cache.resetBoothDictionaryCache();
    const { respond, maps } = sparseFixture();
    const { scope, calls } = stub((name, args) => {
      if (name === fullRpc) return { data: mode === 'invalid-full' ? { ...full, customers: null } : structuredClone(full), error: null };
      if (mode === 'version') {
        if (name === dictRpc) maps[0].templateVersionId += 'x';
      } else {
        // The published count includes a unit missing from the current dictionary.
        maps[0].boothCount = name === sparseRpc ? 3 : 2;
      }
      return respond(name, args);
    });
    if (mode === 'invalid-full') {
      await assert.rejects(entry.loadTaskEntryCatalog(scope, signal), /暂时无法读取活动摊位和客户/);
    } else {
      const result = await entry.loadTaskEntryCatalog(scope, signal);
      assert.deepEqual(result, full);
      const { byId } = lookup.catalogLookupIndex(result);
      assert.equal(byId.get('one1'), undefined);
      assert.equal(byId.get('full-only')?.booth.boothName, '完整社團');
    }
    assert.deepEqual(calls, [sparseRpc, dictRpc, sparseRpc, dictRpc, fullRpc]);
  }
});

test('legacy RPC stubs fall back only for unavailable functions', async () => {
  for (const missing of [sparseRpc, dictRpc]) {
    for (const reason of ['PGRST202', '42883', 'absent', 'mock']) {
      const { respond, maps } = sparseFixture();
      maps[0].mapId += reason;
      const { calls, scope } = stub((name, args) => {
        if (name === fullRpc) return { data: catalog, error: null };
        if (name !== missing) return respond(name, args);
        if (reason === 'mock') throw new Error('Unexpected RPC: ' + name);
        return { error: reason === 'absent' ? { message: 'function ' + name + ' does not exist' } : { code: reason } };
      });
      const result = await entry.loadTaskEntryCatalog(scope, signal);
      assert.equal(result.halls.length, 15);
      assert.deepEqual(calls, missing === sparseRpc ? [sparseRpc, fullRpc] : [sparseRpc, dictRpc, fullRpc]);
    }
  }
  const denied = stub(() => ({ error: { code: '42501' } }));
  await assert.rejects(entry.loadTaskEntryCatalog(denied.scope, signal));
  assert.deepEqual(denied.calls, [sparseRpc]);
});

test('rehearsal sparse and dictionary restore the published order and point reads preserve both halves', async () => {
  const scope = createRehearsalSupabaseClient({ reset: true });
  const args = { p_team_id: scope.teamId, p_event_id: scope.eventId };
  const sparse = await scope.client.rpc(sparseRpc, args);
  assert.equal(sparse.error, null);
  const hall = sparse.data.halls[0];
  assert.ok(hall.venueId && hall.templateVersionId && hall.boothCount > 0);
  assert.ok(Array.isArray(hall.activeBooths) && !('booths' in hall));
  const dict = await scope.client.rpc(dictRpc, { ...args, p_map_ids: [hall.mapId, hall.mapId] });
  assert.equal(dict.error, null);
  assert.equal(dict.data.length, 1);
  assert.equal(dict.data[0].booths.length, hall.boothCount);
  assert.equal(dict.data[0].booths[0].length, 6);
  assert.equal(dict.data[0].templateVersionId, hall.templateVersionId);
  const result = await entry.loadTaskEntryCatalog(scope, signal);
  assert.deepEqual(result.halls[0].booths.map(b => b.id), dict.data[0].booths.map((row: string[]) => row[0]));
  const pair = result.halls[0].booths.find(b => b.joinedBooth)?.joinedBooth;
  assert.ok(pair?.existingProducts?.length);
  for (const id of [pair!.id, ...pair!.boothIds]) {
    const point = await entry.loadTaskEntryBoothMeta(scope, id, signal);
    assert.ok(point && /^\d+$/.test(point.revision));
    assert.equal(point.day, hall.day);
    assert.equal(point.mapId, hall.mapId);
    assert.equal(point.booth.id, id === pair!.id ? pair!.boothIds[0] : id);
    assert.deepEqual(point.booth.joinedBooth, pair);
  }
});

test('FieldTemporaryOrder uses a single small consistent read before legacy fallback', async t => {
  const point = { revision: '9007199254740993', mapId: 'm0', day: days[0], booth: all[0] };
  const { scope, calls } = stub((name, args) => {
    assert.equal(name, metaRpc);
    assert.equal(args.p_booth_id, 'joined0');
    return { data: point, error: null };
  });
  const result = await entry.loadTaskEntryBoothMeta(scope, 'joined0', signal);
  assert.deepEqual(result, point);
  assert.deepEqual(calls, [metaRpc]);
  const bytes = Buffer.byteLength(JSON.stringify(result));
  assert.ok(bytes < 2048);
  t.diagnostic('point ' + bytes + ' bytes, 1 RPC, 0 catalogs');
  for (const code of ['PGRST202', '42883']) {
    const legacy = stub(() => ({ error: { code } }));
    assert.equal(await entry.loadTaskEntryBoothMeta(legacy.scope, 'joined0', signal), null);
  }
  const field = component('FieldTemporaryOrder').split('async function readConsistentFieldBoothMeta')[1].split('const MAX_ITEMS')[0];
  assert.match(field, /loadTaskEntryBoothMeta\(scope, targetBoothId,[\s\S]+if \(point\)[\s\S]+return [\s\S]+loadTaskEntryCatalog\(/);
});
