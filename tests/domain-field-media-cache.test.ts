import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldImageBytes, fieldPrivateImageAge, type FieldImageScope } from '../src/lib/field-image-bytes.ts';
import {
  clearFieldMediaCache,
  fieldMediaCache,
  FieldMediaCache,
  fieldMediaPathKey,
  readFieldAttachmentBytes,
  releaseFieldMediaCache,
} from '../src/lib/field-media-cache.ts';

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

test('cached private attachment read triggers non-blocking SWR revalidation that evicts only on 403/omission and throttles via 25m URL cache', async () => {
  const userId = randomUUID();
  const teamId = randomUUID();
  const eventId = randomUUID();
  const bucket = 'stallrun-field-chat';
  const path = `${teamId}/${eventId}/room-main/msg.png`;
  const key = fieldMediaPathKey(bucket, path);
  let signStatus: 200 | 403 | 503 = 200;
  let signCalls = 0;

  const client = {
    supabaseUrl: 'https://swr-test.supabase.example',
    auth: {
      async getSession() {
        return { data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } }, error: null };
      },
    },
    functions: {
      async invoke(_name: string, params: { body: Record<string, unknown> }) {
        if (params.body.action === 'sign_reads') {
          signCalls++;
          if (signStatus === 200) {
            return { data: { urls: { [path]: `https://cdn.example/${path}` }, fallbackPaths: [] }, error: null };
          }
          const response = new Response(JSON.stringify({ error: `HTTP ${signStatus}` }), { status: signStatus });
          return {
            data: null,
            error: Object.assign(new Error(`HTTP ${signStatus}`), { status: signStatus, statusCode: String(signStatus), context: response }),
          };
        }
        return { data: { mode: 'supabase_fallback' }, error: null };
      },
    },
  } as unknown as SupabaseClient;

  const scope: FieldImageScope = { client, userId, teamId, eventId };
  await fieldImageBytes(client).read(scope, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['chat-img']) }));
  releaseFieldMediaCache(scope);

  // 1. Valid cache hit returns immediately and seeds the 25m URL cache via background SWR.
  let downloads = 0;
  const hit1 = await readFieldAttachmentBytes(scope, bucket, path, async () => { downloads++; return new Blob(['redownload']); }, async () => true);
  assert.equal(await hit1.text(), 'chat-img');
  assert.equal(downloads, 0);
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(signCalls, 1);

  // Second hit within 25m reuses warm URL cache with 0 extra SWR sign calls.
  const hit2 = await readFieldAttachmentBytes(scope, bucket, path, async () => { downloads++; return new Blob(['redownload']); }, async () => true);
  assert.equal(await hit2.text(), 'chat-img');
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(signCalls, 1);
  assert.equal(downloads, 0);

  // 2. Transient 503 during SWR leaves cached bytes intact.
  releaseFieldMediaCache(scope);
  signStatus = 503;
  const hit503 = await readFieldAttachmentBytes(scope, bucket, path, async () => { downloads++; return new Blob(['redownload']); }, async () => true);
  assert.equal(await hit503.text(), 'chat-img');
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(signCalls, 2);
  const hitAfter503 = await readFieldAttachmentBytes(scope, bucket, path, async () => { downloads++; return new Blob(['redownload']); }, async () => true);
  assert.equal(await hitAfter503.text(), 'chat-img');
  assert.equal(downloads, 0);

  // 3. Explicit 403 during SWR (e.g. main-chat access revoked) evicts cached bytes asynchronously.
  releaseFieldMediaCache(scope);
  signStatus = 403;
  const hitBeforeRevoke = await readFieldAttachmentBytes(scope, bucket, path, async () => { downloads++; return new Blob(['redownload']); }, async () => true);
  assert.equal(await hitBeforeRevoke.text(), 'chat-img');
  await new Promise(resolve => setTimeout(resolve, 45));
  const afterRevoke = await readFieldAttachmentBytes(scope, bucket, path, async () => { downloads++; return new Blob(['refetched']); }, async () => true);
  assert.equal(downloads, 1, '403 SWR revocation must evict cached bytes so subsequent read misses cache');
  assert.equal(await afterRevoke.text(), 'refetched');
});
