import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { loadCustomerPortalSnapshot } from '../src/lib/customer-portal/anon-tasks.ts';
import { decodePortalSnapshot } from '../src/lib/customer-portal/decode-snapshot.ts';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY } from '../src/lib/customer-portal/field-policy.ts';
import { taskEntryBoothCandidates } from '../src/lib/task-entry-booth.ts';
import { resolveCatalogBoothStateForAi } from '../src/lib/tweet-ai-entry-adapters.ts';
import type { CustomerPortalCatalogBooth, CustomerPortalTask } from '../src/lib/customer-portal/types.ts';

const token = 'ab'.repeat(32);
const days = ['2026-12-29', '2026-12-30', '2026-12-31'];
const id = (n: number) => '90000000-0000-4000-8000-' + String(n).padStart(12, '0');
const portal = {
  linkId: id(1), eventName: 'Comiket', eventStatus: 'active', eventClosed: false, eventFinalized: false,
  customerName: 'Buyer', accessMode: 'editable', effectiveCanEdit: true, expiresAt: null,
  tokenHint: 'abab', revision: '1', days, frozenDays: [], fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
};
const snapshotRpc = 'customer_portal_snapshot';
const dictionaryRpc = 'customer_portal_map_booth_dictionary';
const sparseArgs = { p_token: token, p_catalog_mode: 'sparse' };
const fullArgs = { p_token: token, p_catalog_mode: 'full' };
const privateFields = { note: 'PRIVATE', boothURL: 'PRIVATE', catalogImages: ['PRIVATE'], assignees: ['PRIVATE'], customerId: 'PRIVATE' };

function active(n = 0, name = '青空') {
  return {
    ...privateFields, id: id(10000 + n), boothName: name, boothInfoUrl: 'https://example.org/' + n,
    hasIndependentTasks: true, hasCatalogImages: true, existingProducts: [{ ...privateFields, name, referenceUnitPriceMinor: 500 }],
  };
}
function pair() {
  const joinedBooth = {
    ...active(), id: id(70000), code: 'A-0001ab', boothIds: [id(10000), id(10001)],
    boothCodes: ['A-0001a', 'A-0001b'], hasTasks: true,
  };
  return [0, 1].map(i => ({ ...active(i), hasIndependentTasks: false, joinedBooth }));
}
function fixture(count = 1, size = 6) {
  const halls = Array.from({ length: count }, (_, h) => ({
    ...privateFields, id: id(100 + h % 5), day: days[Math.floor(h / 5)], name: '東' + h % 5,
    venueName: '東京', canAdd: true, mapId: id(200 + h), templateVersionId: id(300 + h), boothCount: size,
    activeBooths: [] as unknown[], numbering: { format: 'hyphenated', numberWidth: 4 },
  }));
  const entries = halls.map((hall, h) => ({
    ...privateFields, mapId: hall.mapId, templateVersionId: hall.templateVersionId,
    booths: Array.from({ length: size }, (_, i) => {
      const num = 1 + (i >> 1);
      const suffix = i % 2 ? 'b' : 'a';
      return [id(10000 + h * size + i), 'A-' + String(num).padStart(4, '0') + suffix, 'A', num, suffix, 'cell-' + num] as [string, string, string, number, string, string];
    }),
  }));
  const body = { portal, tasks: [] as CustomerPortalTask[], catalog: { days, canAdd: true, halls } };
  return { halls, entries, body };
}

function mock(snapshot: (args: Record<string, unknown>) => unknown, dictionary: (maps: string[]) => unknown = () => assert.fail('unexpected dictionary RPC'),
  unsupported?: { code?: string; message: string }) {
  const polls: Record<string, unknown>[] = [];
  const batches: string[][] = [];
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      const sent = structuredClone(args);
      return { async abortSignal(signal: AbortSignal) {
        signal.throwIfAborted();
        if (name === snapshotRpc) {
          polls.push(sent);
          if (unsupported && 'p_catalog_mode' in sent) return { error: unsupported };
          return { data: snapshot(sent), error: null };
        }
        assert.equal(name, dictionaryRpc);
        const maps = sent.p_map_ids as string[];
        assert.deepEqual(sent, { p_token: token, p_map_ids: maps });
        batches.push(maps);
        return { data: await dictionary(maps), error: null };
      } };
    },
  } as unknown as SupabaseClient;
  return { polls, batches, load: (signal = new AbortController().signal) => loadCustomerPortalSnapshot(client, token, signal) };
}

test('3 days × 5 halls × 2000 booths: one batch, live overlays, no retransmission, single-map replacement', async t => {
  const { halls, entries, body } = fixture(15, 2000);
  const rpc = mock(() => body, ids => entries.filter(entry => ids.includes(entry.mapId)).reverse());
  const first = await rpc.load();
  assert.deepEqual(rpc.polls, [sparseArgs]);
  assert.deepEqual(rpc.batches, [halls.map(h => h.mapId)]);
  assert.equal(first.catalog!.halls.reduce((n, h) => n + h.booths.length, 0), 30000);
  assert.deepEqual(first.catalog!.halls[0].booths[0], {
    id: id(10000), code: 'A-0001a', prefix: 'A', number: 1, suffix: 'a', cellId: 'cell-1',
    hasIndependentTasks: false, boothName: null, boothInfoUrl: null, hasCatalogImages: false, existingProducts: [],
  });
  body.tasks.push({
    taskId: id(7), taskVersion: '1', requestId: id(8), eventBoothId: id(10002), eventMapId: halls[0].mapId,
    boothIsMapped: true, eventDay: days[0], venueName: '東京', hallName: '東0', boothCode: 'A-0002a',
    boothName: null, boothInfoUrl: null, itemName: '新刊', quantityRequested: 1, unitLabel: '本',
    referenceUnitPriceMinor: 500, maxUnitPriceMinor: null, priority: 'normal', note: 'own request',
    demandImages: [], externalImages: [], executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null,
    purchase: null, pendingAllocation: false, settlementFrozen: false, settlementLocationLocked: false,
    locked: false, priorityLocked: false, lockReason: null,
  });
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const name = '社團' + i;
    halls[0].activeBooths = [...pair(), { ...active(2, name), boothInfoUrl: 'https://example.org/live/' + i }];
    const start = performance.now();
    const next = await rpc.load();
    times.push(performance.now() - start);
    assert.equal(next.tasks[0].itemName, '新刊');
    const [a, b, c] = next.catalog!.halls[0].booths;
    assert.deepEqual(a.joinedBooth, b.joinedBooth);
    assert.equal(a.joinedBooth?.code, 'A-0001ab');
    assert.equal(a.joinedBooth?.existingProducts?.[0].referenceUnitPriceMinor, 500);
    assert.equal(c.boothName, name);
    assert.equal(c.boothInfoUrl, 'https://example.org/live/' + i);
    assert.equal(c.hasIndependentTasks, true);
    assert.deepEqual(c.existingProducts, [{ name, referenceUnitPriceMinor: 500 }]);
    assert.equal(rpc.batches.length, 1);
  }
  halls[0].activeBooths = [];
  assert.deepEqual((await rpc.load()).catalog!.halls[0].booths[0], first.catalog!.halls[0].booths[0]);
  assert.equal(first.catalog!.halls[0].booths[2].boothName, null);
  assert.equal(rpc.batches.length, 1);
  const old = halls[9].templateVersionId;
  halls[9].templateVersionId = entries[9].templateVersionId = id(999);
  entries[9].booths[0] = [id(80000), 'B-0001a', 'B', 1, 'a', 'cell-1'];
  assert.equal((await rpc.load()).catalog!.halls[9].booths[0].code, 'B-0001a');
  await rpc.load();
  assert.deepEqual(rpc.batches.slice(1), [[halls[9].mapId]]);
  halls[9].templateVersionId = entries[9].templateVersionId = old;
  await rpc.load();
  assert.deepEqual(rpc.batches.slice(2), [[halls[9].mapId]], 'evicted version must be reloaded even on rollback');
  assert.deepEqual(rpc.polls, Array(10).fill(sparseArgs));
  t.diagnostic('dictionary batches: 15 maps, 0 × 6 polls, 1 replacement, 0, 1 rollback. Warm poll ms: ' + times.map(n => n.toFixed(3)));
});

test('legacy full and sparse payloads share the nested portal whitelist, including joined products', async () => {
  const { body, halls, entries } = fixture();
  halls[0].activeBooths = pair();
  const { activeBooths, templateVersionId, boothCount, ...hall } = halls[0];
  const booths = entries[0].booths.map(([id, code, prefix, number, suffix, cellId], i) => ({
    id, code, prefix, number, suffix, cellId, boothName: null, boothInfoUrl: null, hasCatalogImages: false,
    hasIndependentTasks: false, existingProducts: [], ...pair().at(i),
  }));
  const full = { ...body, catalog: { ...body.catalog, halls: [{ ...hall, booths }] } };
  const old = mock(() => full);
  const legacy = await old.load();
  assert.deepEqual(old.polls, [sparseArgs]);
  assert.deepEqual(legacy, decodePortalSnapshot(full));
  const decoded = decodePortalSnapshot(body);
  assert.doesNotMatch(JSON.stringify(decoded.catalog), /PRIVATE|boothURL|catalogImages|assignees|customerId|"note"/);
  assert.doesNotMatch(JSON.stringify(legacy.catalog), /PRIVATE|boothURL|catalogImages|assignees|customerId|"note"/);
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const current = await mock(() => body, () => entries).load();
  assert.deepEqual(current, legacy);
  for (const invalid of [
    { boothCount: -1 }, { boothCount: '6' }, { templateVersionId: 12 }, { activeBooths: {} },
    { activeBooths: [active(), active()] }, { activeBooths: [{ ...active(), hasCatalogImages: 1 }] },
    { activeBooths: [{ ...active(), boothInfoUrl: 'javascript:alert(1)' }] }, { booths },
  ]) {
    assert.throws(() => decodePortalSnapshot({ ...body, catalog: { ...body.catalog, halls: [{ ...halls[0], ...invalid }] } }));
  }
});

test('null/locked/disabled catalogs skip dictionaries. Only unsupported signatures retry the legacy request', async () => {
  for (const patch of [
    { accessMode: 'read_only', effectiveCanEdit: false }, { fieldPolicy: { ...portal.fieldPolicy, allowAdd: false } },
    { cutoffLocked: true, effectiveCanEdit: false }, { writeLockReason: 'event_closed', effectiveCanEdit: false }, {},
  ]) {
    const rpc = mock(() => ({ portal: { ...portal, ...patch }, tasks: [], catalog: null }));
    assert.equal((await rpc.load()).catalog, null);
    assert.deepEqual(rpc.polls, [sparseArgs]);
  }
  const { body } = fixture();
  body.catalog.canAdd = false;
  assert.equal((await mock(() => body).load()).catalog?.canAdd, false);
  const legacy = { ...body, catalog: { days, canAdd: true, halls: [{ ...body.catalog.halls[0], activeBooths: undefined, booths: [] }] } };
  for (const error of [
    { code: 'PGRST202', message: 'missing' }, { code: '42883', message: 'missing' },
    { message: 'Unknown parameter p_catalog_mode for customer_portal_snapshot' },
  ]) {
    const rpc = mock(() => legacy, undefined, error);
    assert.deepEqual((await rpc.load()).catalog?.halls[0].booths, []);
    assert.deepEqual(rpc.polls, [sparseArgs, { p_token: token }]);
  }
  const denied = mock(() => legacy, undefined, { code: '42501', message: 'This share link is unavailable.' });
  await assert.rejects(denied.load());
  assert.deepEqual(denied.polls, [sparseArgs]);
});

test('concurrent polls coalesce, count changes refetch, mismatched dictionaries retry once and never mix versions', async () => {
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { halls, entries, body } = fixture(2);
  const rpc = mock(() => body, () => entries);
  await Promise.all([rpc.load(), rpc.load(), rpc.load()]);
  assert.deepEqual(rpc.batches, [halls.map(h => h.mapId)]);
  entries[0].booths.pop();
  halls[0].boothCount--;
  const changed = mock(() => body, () => [entries[0]]);
  assert.equal((await changed.load()).catalog!.halls[0].booths.length, 5);
  assert.deepEqual(changed.batches, [[halls[0].mapId]]);
  entries[0].templateVersionId = id(5000);
  halls[0].templateVersionId = id(4000);
  const raced = mock(() => body, () => {
    halls[0].templateVersionId = entries[0].templateVersionId;
    return [entries[0]];
  });
  assert.equal((await raced.load()).catalog!.halls[0].booths.length, 5);
  assert.deepEqual(raced.batches, [[halls[0].mapId], [halls[0].mapId]]);
  assert.deepEqual(raced.polls, [sparseArgs, sparseArgs]);
  await raced.load();
  assert.deepEqual(raced.polls, [sparseArgs, sparseArgs, sparseArgs]);
  assert.equal(raced.batches.length, 2, 'the corrected dictionary stays hot');
});

test('persistent count mismatch falls back to one whitelisted full snapshot and never seeds the cache', async () => {
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { body, halls, entries } = fixture();
  const { activeBooths, templateVersionId, boothCount, ...hall } = halls[0];
  halls[0].boothCount++;
  halls[0].activeBooths = [active(0, 'stale')];
  const booths = entries[0].booths.map(([id, code, prefix, number, suffix, cellId], i) => ({
    ...active(i, 'full only'), id, code, prefix, number, suffix, cellId,
  }));
  const full = {
    portal: { ...portal, revision: '3' },
    tasks: [{
      taskId: id(7), taskVersion: '3', requestId: id(8), eventBoothId: booths[0].id, eventMapId: hall.mapId,
      boothIsMapped: true, eventDay: hall.day, venueName: hall.venueName, hallName: hall.name, boothCode: booths[0].code,
      boothName: null, boothInfoUrl: null, itemName: '既有需求', quantityRequested: 1, unitLabel: '本',
      referenceUnitPriceMinor: 500, maxUnitPriceMinor: null, priority: 'normal', note: 'own request',
      demandImages: [], externalImages: [], executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null,
      purchase: null, pendingAllocation: false, settlementFrozen: false, settlementLocationLocked: false,
      locked: false, priorityLocked: false, lockReason: null, assignees: ['PRIVATE'],
    }],
    catalog: { ...body.catalog, halls: [{ ...hall, booths }] },
  };
  const stale = mock(args => args.p_catalog_mode === 'full' ? full : body, () => entries);
  const result = await stale.load();
  assert.deepEqual(stale.polls, [sparseArgs, sparseArgs, fullArgs]);
  assert.deepEqual(stale.batches, [[hall.mapId], [hall.mapId]]);
  assert.deepEqual(result, decodePortalSnapshot(full));
  assert.equal(result.portal.revision, '3');
  assert.equal(result.tasks[0].itemName, '既有需求');
  assert.equal(result.tasks[0].note, 'own request');
  assert.equal(result.catalog?.halls[0].booths[0].boothName, 'full only');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|stale/);

  // Repair the count without changing the version. Neither the rejected rows
  // nor the full response may satisfy the next sparse load.
  halls[0].boothCount = boothCount;
  halls[0].activeBooths = [];
  entries[0].booths[0][1] = 'A-NEW';
  const repaired = mock(() => body, () => entries);
  const next = await repaired.load();
  assert.equal(next.catalog?.halls[0].booths[0].code, 'A-NEW');
  assert.equal(next.catalog?.halls[0].booths[0].boothName, null);
  await repaired.load();
  assert.deepEqual(repaired.batches, [[hall.mapId]]);
  assert.deepEqual(repaired.polls, [sparseArgs, sparseArgs]);
});

test('unknown active ID with an unchanged count refetches before full fallback, including legacy signature', async () => {
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { body, halls, entries } = fixture();
  halls[0].activeBooths = [active(99)];
  const rpc = mock(args => {
    if (args.p_catalog_mode === 'sparse') return body;
    if (args.p_catalog_mode === 'full') throw { code: 'PGRST202', message: 'missing' };
    return { portal: { ...portal, accessMode: 'read_only', effectiveCanEdit: false }, tasks: [], catalog: null };
  }, () => entries);
  const result = await rpc.load();
  assert.equal(result.portal.accessMode, 'read_only');
  assert.equal(result.catalog, null);
  assert.deepEqual(rpc.polls, [sparseArgs, sparseArgs, fullArgs, { p_token: token }]);
  assert.deepEqual(rpc.batches, [[halls[0].mapId], [halls[0].mapId]]);
  halls[0].activeBooths = [];
  const next = mock(() => body, () => entries);
  await next.load();
  assert.deepEqual(next.batches, [[halls[0].mapId]]);
});

test('dictionary decoder keeps only six static fields and rejects malformed or duplicate tuples', async () => {
  const { decodePortalBoothDictionary } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  const { entries } = fixture();
  const one = entries[0];
  const tuple = one.booths[0];
  assert.doesNotMatch(JSON.stringify(decodePortalBoothDictionary(entries)), /PRIVATE/);
  for (const booths of [
    [tuple.slice(0, 5)], [[...tuple, 'PRIVATE']], [tuple, tuple],
    ...[12, false, 12, '1', 3, null].map((bad, i) => [tuple.map((field, j) => i === j ? bad : field)]),
    [[tuple[0], tuple[1], 'A', -1, 'a', 'cell']],
  ]) assert.throws(() => decodePortalBoothDictionary([{ ...one, booths }]));
  assert.throws(() => decodePortalBoothDictionary([one, one]));
  assert.throws(() => decodePortalBoothDictionary(one));
});

test('Supabase serializes normalized sparse and dictionary POST bodies without tenant or staff fields', async () => {
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { body, entries, halls } = fixture();
  const sent: unknown[] = [];
  const client = createClient('https://example.invalid', 'public-test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        sent.push([request.method, path, await request.json()]);
        return Response.json(path.endsWith(snapshotRpc) ? body : entries);
      },
    },
  });
  const result = await loadCustomerPortalSnapshot(client, token.toUpperCase(), new AbortController().signal);
  assert.equal(result.catalog?.halls[0].booths.length, 6);
  assert.deepEqual(sent, [
    ['POST', '/rest/v1/rpc/' + snapshotRpc, sparseArgs],
    ['POST', '/rest/v1/rpc/' + dictionaryRpc, { p_token: token, p_map_ids: [halls[0].mapId] }],
  ]);
});

test('30k booth index: exact, substring, ID, misses and paired cells preserve ordered UI choices without scanning', async t => {
  const { portalBoothIndex } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  const { entries } = fixture(1, 30000);
  const rows: CustomerPortalCatalogBooth[] = entries[0].booths.map(([id, code, prefix, number, suffix, cellId]) =>
    ({ id, code, prefix, number, suffix, cellId }));
  rows.splice(0, 2, ...[8, 9].map(number => ({
    id: id(10000 + number - 8), code: '東-000' + number, prefix: '東', number, suffix: '', cellId: 'two',
  })));
  let reads = 0;
  const guarded = new Proxy(rows, { get(target, key, receiver) {
    if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  } });
  const index = portalBoothIndex(guarded);
  const queries = ['Ａ－１５０００ｂ', 'A-15000ab', 'A15000', 'A-0002', 'A-', '991', '東8+9', '東00080009', 'Z9999', ''];
  for (const query of queries) {
    const expected = taskEntryBoothCandidates(rows, query);
    reads = 0;
    const actual = index.candidates(query);
    assert.equal(actual.match?.id, expected.match?.id);
    assert.deepEqual(actual.joined, expected.joined);
    assert.equal(Boolean(actual.joinedRequested), Boolean(expected.joinedRequested));
    assert.deepEqual(actual.suggestions.map(b => b.id), expected.suggestions.slice(0, 80).map(b => b.id));
    assert.ok(reads <= 100, query + ' read ' + reads + ' booths');
  }
  reads = 0;
  assert.equal(portalBoothIndex(guarded), index);
  const times: number[] = [];
  index.byId(id(39999));
  for (let i = 0; i < 100; i++) {
    const query = queries[i % queries.length];
    const start = performance.now();
    const last = index.byId(id(39999));
    const result = index.candidates(query);
    times.push(performance.now() - start);
    assert.equal(last, rows.at(-1));
    assert.ok(result.suggestions.length <= 80);
  }
  assert.ok(reads <= 10100);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const max = Math.max(...times);
  t.diagnostic('100 ID + candidate lookups on 30k rows, mean ' + mean.toFixed(4)
    + ' ms, max ' + max.toFixed(4) + ' ms, source array reads ' + reads);
  assert.ok(mean < 2, 'mean lookup ' + mean + ' ms');
  assert.ok(max < 25, 'max lookup ' + max + ' ms');
});

test('day-scoped lookup, mobile/desktop projection and AI use current rows including both halves', async () => {
  const { clearPortalBoothDictionaryCacheForTests, portalCatalogIndex } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { body, halls, entries } = fixture(15, 2000);
  halls[0].activeBooths = pair();
  const rpc = mock(() => body, () => entries);
  const first = (await rpc.load()).catalog!;
  const index = portalCatalogIndex(first, [days[1]]);
  assert.equal(index.usable.length, 10);
  assert.equal(index.usableHall(halls[0].id, days[2]), first.halls[10]);
  assert.equal(index.usableHall(halls[0].id, days[1]), undefined);
  assert.equal(index.locate(id(39999))?.booth, first.halls[14].booths[1999]);
  assert.equal(index.joined.get(id(70000))?.joinedBooth?.code, 'A-0001ab');
  const groups = index.forTasks([id(10000), id(39999)]);
  assert.equal(groups.halls.flatMap(h => h.booths).length, 16);
  assert.equal(groups.halls[14].booths.at(-1)?.id, id(39999));
  const query = { eventDay: days[0], hallId: halls[0].id, boothCode: 'Ａ０００１ａｂ' };
  const portalCatalog = index.forAi(query.boothCode);
  assert.equal(portalCatalog.halls.flatMap(h => h.booths).length, 20);
  const result = resolveCatalogBoothStateForAi(portalCatalog.halls, query, { portalCatalog });
  assert.equal(result?.boothId, id(10000));
  assert.equal(result?.joinedBoothId, id(10001));
  assert.equal(result?.existingBoothName, '青空');
  assert.equal(result?.hasCatalogImages, true);
  halls[0].activeBooths = [active(0, '新名')];
  const latest = portalCatalogIndex((await rpc.load()).catalog!, []);
  assert.equal(latest.joined.size, 0);
  assert.equal(latest.locate(id(10000))?.booth.boothName, '新名');
  assert.equal(index.locate(id(10000))?.booth.joinedBooth?.hasTasks, true);
  assert.equal(rpc.batches.length, 1);
});

test('a single mismatched hall in a cold batch does not retransmit the good maps on retry', async () => {
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { body, entries, halls } = fixture(3);
  entries[1].templateVersionId = id(5001);
  const rpc = mock(() => body, ids => {
    halls[1].templateVersionId = entries[1].templateVersionId;
    return entries.filter(row => ids.includes(row.mapId));
  });
  const result = await rpc.load();
  assert.equal(result.catalog?.halls.length, 3);
  assert.deepEqual(rpc.batches, [halls.map(h => h.mapId), [halls[1].mapId]]);
});

test('cancelling an earlier poll does not cancel a shared static dictionary for the newer poll', async () => {
  const { clearPortalBoothDictionaryCacheForTests } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const { body, entries } = fixture();
  let notify!: () => void;
  let finish!: (value: typeof entries) => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const reply = new Promise<typeof entries>(resolve => { finish = resolve; });
  const rpc = mock(() => body, () => { notify(); return reply; });
  const controller = new AbortController();
  const first = rpc.load(controller.signal);
  await started;
  const second = rpc.load();
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  finish(entries);
  assert.equal((await second).catalog?.halls[0].booths.length, 6);
  assert.equal(rpc.batches.length, 1);
});
