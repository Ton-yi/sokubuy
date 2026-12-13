import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { clearFieldMediaCache, fieldMediaCache, FieldMediaCache } from '../src/lib/field-media-cache.ts';

test('card and drawer share pending image signatures and immediately reuse successful URLs', async () => {
  const cache = new FieldMediaCache<string>(80_000, 20);
  const batches: string[][] = [];
  const fetch = async (keys: string[]) => {
    batches.push(keys);
    return new Map(keys.map(key => [key, key + '-signed']));
  };
  const [card, drawer] = await Promise.all([cache.read(['a'], fetch), cache.read(['a', 'b'], fetch)]);
  assert.deepEqual(batches, [['a'], ['b']]);
  assert.equal(card.get('a'), drawer.get('a'));
  assert.equal(cache.peek('b'), 'b-signed');
  await cache.read(['b'], fetch);
  assert.equal(batches.length, 2);
  cache.forget(['a']);
  assert.equal(cache.peek('a'), undefined);
});

test('empty albums cache, failed media can retry, and a cleared pending lookup cannot restore stale results', async () => {
  const cache = new FieldMediaCache<string[]>(60_000, 2);
  await assert.rejects(cache.read(['a'], async () => { throw new Error('offline'); }));
  assert.equal(cache.peek('a'), undefined);
  let resolve!: (value: Map<string,string[]>) => void;
  const first = cache.read(['a'], () => new Promise(done => { resolve = done; }));
  cache.forget(['a']);
  await cache.read(['a'], async () => new Map([['a', []]]));
  resolve(new Map([['a', ['stale']]]));
  await first;
  assert.deepEqual(cache.peek('a'), []);
});

test('image caches expire before a URL expires and stay separate by actor and event', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const scope = { client: {} as SupabaseClient, teamId: 'team', userId: 'first', eventId: 'event' };
  const urls = fieldMediaCache(scope).urls;
  await urls.read(['a'], async () => new Map([['a', 'original']]));
  assert.equal(fieldMediaCache({ ...scope, userId: 'second' }).urls.peek('a'), undefined);
  assert.equal(fieldMediaCache({ ...scope, eventId: 'another' }).urls.peek('a'), undefined);
  t.mock.timers.tick(20 * 60 * 1000);
  assert.equal(urls.peek('a'), 'original');
  t.mock.timers.tick(5 * 60 * 1000 + 1_000);
  assert.equal(urls.peek('a'), undefined);
  await urls.read(['a'], async () => new Map([['a', 'fresh']]));
  assert.equal(urls.peek('a'), 'fresh');
  clearFieldMediaCache(scope);
  assert.equal(fieldMediaCache(scope).urls.peek('a'), undefined);
});
