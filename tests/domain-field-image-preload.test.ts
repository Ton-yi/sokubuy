import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import {
  fieldImageByteLimits,
  fieldImageByteEvictions,
  fieldPreloadBudget,
  readFieldImagePreloadManifest,
  writeFieldImagePreloadManifest,
} from '../src/lib/field-image-byte-store.ts';
import { collectFieldEventImageManifest, preloadDemandImages, warmEventImages, type PreloadImage } from '../src/lib/field-image-preload.ts';
const scope = { client: {} as SupabaseClient, teamId: 't', eventId: 'e', userId: 'u' };
const MiB = 1024 * 1024;
const signal = new AbortController().signal;
const image = (path: string) => ({ path, url: '', alt: '' });
const items = (n: number): PreloadImage[] => Array.from({ length: n }, (_, index) => ({
  key: String(index), kind: 'storage', bucket: 'stallrun-demand-images', path: String(index),
}));

test('manifest combines two days and halls, all image roles and legacy sources, deduplicated by actual source', () => {
  const rows = [
    { eventDay: '2026-11-18', hallName: '东', productImages: [image('p')], boothPhoto: image('booth'), catalogImages: [image('c')],
      boothTaskNote: { images: [image('c')] }, orderNoteImages: [image('note')] },
    { eventDay: '2026-11-19', hallName: '西', importedOrderNote: { images: [image('imported')] }, boothImage: [image('c')],
      requestImage: [{ url: 'https://example.test/p', alt: 'legacy' }, { url: 'data:image/png;base64,eA==', alt: '' }] },
  ] as unknown as CloudDemandTask[];
  const result = preloadDemandImages(scope, rows);
  assert.deepEqual(result.filter(row => row.kind === 'storage').map(row => row.path), ['c', 'p', 'booth', 'note', 'imported']);
  assert.equal(result.filter(row => row.kind === 'external').length, 1);
  assert.equal(result.filter(row => row.kind === 'inline').length, 1);
});

test('explicit preload can retain a medium convention over both ordinary browsing limits', async () => {
  const budget = fieldPreloadBudget({ quota: 1_000 * MiB, usage: 200 * MiB });
  const entries = new Map<string, number>();
  let stamp = 0, active = 0, peak = 0, loads = 0;
  const rows: {id:string;size:number;lastUsed:number;expiresAt:number}[] = [];
  const io = { budget, stored: async () => new Map(entries),
    load: async (item: PreloadImage) => {
      active++; peak = Math.max(peak, active);
      await Promise.resolve();
      const row = { id: item.key, size: 400 * 1024, expiresAt: 5000, lastUsed: ++stamp };
      const evicted = fieldImageByteEvictions(rows, row, 0, budget);
      for (const key of evicted) entries.delete(key);
      rows.push(row); entries.set(item.key, row.size); active--; loads++;
    }, finishWrites: async () => {} };
  const result = await warmEventImages(items(200), io, signal, () => {});
  assert.equal(result.retained, 200); assert.equal(result.notStored, 0);
  assert.ok([...entries.values()].reduce((a,b) => a+b,0) > fieldImageByteLimits.bytes);
  assert.equal(peak, 6);
  const retry = await warmEventImages(items(200), io, signal, () => {});
  assert.equal(retry.retained, 200); assert.equal(loads, 200);
  assert.equal(fieldPreloadBudget({ quota: 2 * MiB, usage: MiB }).bytes, MiB / 2);
});

test('physical eviction, nonpersisted external bytes, failures and embedded images have honest disjoint totals', async () => {
  let present = new Map<string, number>([['0', 1]]);
  const ordered = [...items(6), { kind:'inline', key:'data', url:'data:image/png;base64,WA==' }] as PreloadImage[];
  const result = await warmEventImages(ordered, {
    budget: { count: 15, bytes: 100 }, stored: async () => new Map(present),
    load: async item => {
      if (item.key === '2') throw new Error('denied');
      if (item.key === '3') return;
      present.set(item.key, 4);
    }, finishWrites: async () => { present.delete('0'); },
  }, signal, () => {});
  assert.equal(result.total, 7); assert.equal(result.retained, 3); assert.equal(result.inline, 1);
  assert.equal(result.failed, 1); assert.equal(result.notStored, 2);
});

test('noncacheable resources do not occupy slots ahead of cacheable images', async () => {
  const present = new Map<string, number>();
  const result = await warmEventImages(items(8), {
    budget: { count: 3, bytes: 99 }, stored: async () => new Map(present),
    load: async item => { if (Number(item.key) >= 4) present.set(item.key, 1); },
    finishWrites: async () => {},
  }, signal, () => {});
  assert.equal(result.retained, 3); assert.equal(result.notStored, 5);
});

test('stopping a preload never announces completion', async () => {
  const controller = new AbortController();
  const phases: string[] = [];
  await assert.rejects(warmEventImages(items(2), {
    budget: { count: 10, bytes: 100 }, stored: async () => new Map(), load: async () => controller.abort(),
    finishWrites: async () => {},
  }, controller.signal, progress => phases.push(progress.phase)));
  assert.ok(!phases.includes('done'));
});

test('collectFieldEventImageManifest marks partialDiscovery when a core source fails and preserves previous authoritative manifest', async t => {
  const kv = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => kv.get(k) ?? null,
    setItem: (k: string, v: string) => { kv.set(k, v); },
    removeItem: (k: string) => { kv.delete(k); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mockStorage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const userId = randomUUID();
  const teamId = randomUUID();
  const eventId = randomUUID();
  const makeChain = (result: { data: unknown; error: unknown }) => {
    const chain: Record<string, unknown> = {
      eq: () => chain, neq: () => chain, gt: () => chain, order: () => chain,
      limit: () => chain, setHeader: () => chain, abortSignal: () => chain,
      then: (ok?: (v: unknown) => unknown, err?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, err),
    };
    return chain;
  };
  const client = {
    supabaseUrl: 'https://partial-discovery.supabase.example',
    auth: { async getSession() { return { data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } }, error: null }; } },
    rpc: (name: string) => makeChain(name === 'list_demand_tasks' ? { data: null, error: { message: 'timeout' } } : { data: [], error: null }),
    from: () => ({ select: () => makeChain({ data: [], error: null }) }),
    storage: { from: () => ({ setHeader() { return this; }, list: async () => ({ data: [], error: null }) }) },
    functions: { invoke: async () => ({ data: { items: [], hasMore: false, nextCursor: null }, error: null }) },
  } as unknown as SupabaseClient;

  const partialScope = { client, userId, teamId, eventId };
  await writeFieldImagePreloadManifest(partialScope, ['existing-a', 'existing-b']);

  const manifest = await collectFieldEventImageManifest(partialScope, new AbortController().signal);
  assert.equal(manifest.images.length, 0);
  assert.equal(manifest.partialDiscovery, true);
  assert.ok(manifest.failedSources >= 1);
  // Previous authoritative manifest must remain untouched when discovery is partial.
  assert.equal(readFieldImagePreloadManifest(partialScope)?.total, 2);
});
