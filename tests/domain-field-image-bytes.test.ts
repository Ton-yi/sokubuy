import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DirectImageFallback, FieldImageBytes, fetchFieldImageBlob, fieldImageResourceKey, openFieldImageBlob } from '../src/lib/field-image-bytes.ts';
import type { FieldImageByteScope } from '../src/lib/field-image-byte-store.ts';

const scope = { userId: 'buyer', teamId: 'team', eventId: 'event' };
const noDisk = { read: async () => undefined, write: async () => {}, remove: async () => {} };
const body = (text: string) => ({ blob: new Blob([text], { type: 'image/png' }) });

test('thumbnail, reader, and reopened sheet share one transfer and recheck cached authorization', async () => {
  const cache = new FieldImageBytes(noDisk);
  let loads = 0;
  const read = () => cache.read(scope, 'photo', 1_000, async () => { loads++; return body('ok'); });
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(a, b);
  assert.equal(await (await read()).text(), 'ok');
  await assert.rejects(cache.read(scope, 'photo', 1_000, async () => body('unused'), async () => { throw new Error('denied'); }), /denied/);
  assert.equal(loads, 1);
});

test('a fresh session reuses disk content only in its own scope, after authorization', async () => {
  const rows = new Map<string, {blob: Blob; expires: number}>();
  const store = {
    ...noDisk, read: async (scope: FieldImageByteScope, key: string) => rows.get(JSON.stringify([scope, key])),
    write: async (scope: FieldImageByteScope, key: string, blob: Blob) => { rows.set(JSON.stringify([scope, key]), {blob, expires: Date.now() + 1000}); },
  };
  const read = (cache: FieldImageBytes, userId: string, download: () => Promise<{ blob: Blob }>, auth?: () => Promise<void>) =>
    cache.read({ ...scope, userId }, 'cat', 1_000, download, auth);
  await read(new FieldImageBytes(store), 'buyer', async () => body('buyer-image'));
  const reopened = new FieldImageBytes(store);
  let checks = 0;
  const forbidden = async () => { throw new Error('no network body expected'); };
  assert.equal(await (await read(reopened, 'buyer', forbidden, async () => { checks++; })).text(), 'buyer-image');
  await assert.rejects(read(reopened, 'buyer', forbidden, async () => { throw new Error('access lost'); }), /access lost/);
  assert.equal(checks, 1);
  assert.equal(await (await read(reopened, 'second', async () => body('second-image'))).text(), 'second-image');
});

test('session memory evicts by bytes and LRU, skips failed and explicitly uncacheable results', async () => {
  const cache = new FieldImageBytes(noDisk, 4);
  const loads: string[] = [];
  const read = (key: string, retain = true) => cache.read(scope, key, 5_000, async () => {
    loads.push(key); return { ...body('xx'), retain };
  });
  await read('a'); await read('b'); await read('a'); await read('c'); await read('b');
  await read('uncached', false); await read('uncached', false);
  await assert.rejects(cache.read(scope, 'fail', 1_000, async () => { throw new Error('network'); }));
  await read('fail');
  assert.deepEqual(loads, ['a', 'b', 'c', 'b', 'uncached', 'uncached', 'fail']);
});

test('logging out cancels a pending read and prevents a late disk write or stale reuse', async () => {
  const writes: string[] = [];
  const cache = new FieldImageBytes({ ...noDisk, write: async (_scope, key) => { writes.push(key); } });
  let started!: () => void, finish!: () => void;
  const ready = new Promise<void>(r => { started = r; });
  const deferred = new Promise<void>(r => { finish = r; });
  const pending = cache.read(scope, 'image', 5_000, async () => { started(); await deferred; return body('old'); });
  await ready;
  cache.setActor(null);
  finish();
  await assert.rejects(pending);
  await assert.rejects(cache.read(scope, 'image', 5_000, async () => body('old')), /账号/);
  cache.setActor('buyer');
  assert.equal(await (await cache.read(scope, 'image', 5_000, async () => body('fresh'))).text(), 'fresh');
  assert.deepEqual(writes, ['image']);
});

test('a pending durable write does not hold up image display and is aborted on logout', async () => {
  let writer: AbortSignal | undefined;
  const cache = new FieldImageBytes({ ...noDisk, write: async (_scope, _key, _blob, _age, signal) => {
    writer = signal;
    await new Promise<void>(done => signal?.addEventListener('abort', () => done(), { once: true }));
  } });
  const blob = await cache.read(scope, 'id', 1_000, async () => body('small'));
  assert.equal(await blob.text(), 'small');
  assert.equal(writer?.aborted, false);
  cache.setActor(null);
  assert.equal(writer?.aborted, true);
});

test('expiring capabilities, local blob URLs and embedded data stay outside external disk cache keys', () => {
  const owner = { ...scope, client: {} as SupabaseClient };
  assert.equal(fieldImageResourceKey({ scope: owner, bucket: 'catalog', path: 'private/key' }, 'https://project/p?token=x'), '["catalog","private/key"]');
  for (const url of ['data:image/png;base64,xx', 'blob:https://site/id', 'https://example/p?X-Amz-Signature=x',
    'https://example/storage/v1/object/sign/b/p', 'https://example/a?token=x', 'https://user:password@example/a']) {
    assert.equal(fieldImageResourceKey({ scope: owner }, url), undefined);
  }
  assert.ok(fieldImageResourceKey({ scope: owner }, 'https://cdn.example/photo?id=2'));
});

test('external image bodies keep only explicit freshness and respect cache control and age', async t => {
  const request = t.mock.method(globalThis, 'fetch');
  const signal = new AbortController().signal;
  for (const [policy, age, retain] of [['public,max-age=10','2',true],['no-store,max-age=10','0',false],
    ['no-cache,max-age=10','0',false],['max-age=1','3',false],['','0',false]] as const) {
    request.mock.mockImplementationOnce(async () => new Response('bytes', { headers: { 'content-type': 'image/png', 'cache-control': policy, age } }));
    const result = await fetchFieldImageBlob('https://cdn.example/p', signal, true);
    assert.equal(result.retain, retain);
    if (retain) assert.equal(result.maxAge, 8000);
  }
});

test('the mounted thumbnail and viewer keep one blob URL until every image and its cache release it', async t => {
  let revoked = 0;
  t.mock.method(URL, 'revokeObjectURL', () => { revoked++; });
  const cache = new FieldImageBytes(noDisk);
  const blob = await cache.read(scope, 'photo', 5_000, async () => body('pixels'));
  const card = openFieldImageBlob(blob);
  const viewer = openFieldImageBlob(blob);
  assert.equal(card.url, viewer.url);
  card.release();
  await cache.clear(scope);
  assert.equal(revoked, 0);
  viewer.release();
  assert.equal(revoked, 1);
});

test('a memory hit evicted while its grant is being checked does not return to the LRU uncounted', async () => {
  const cache = new FieldImageBytes(noDisk, 2);
  let loads = 0;
  const load = async () => { loads++; return body('xx'); };
  await cache.read(scope, 'a', 5000, load);
  let started!: () => void, grant!: () => void;
  const checking = new Promise<void>(resolve => { started = resolve; });
  const allowed = new Promise<void>(resolve => { grant = resolve; });
  const pending = cache.read(scope, 'a', 5000, load, async () => { started(); await allowed; });
  await checking;
  await cache.read(scope, 'b', 5000, load);
  grant();
  await pending;
  await cache.read(scope, 'a', 5000, load);
  assert.equal(loads, 3);
});

test('concurrent FieldImageBytes waiters sharing a DirectImageFallback rejection both receive the authorized fallback URL', async () => {
  const cache = new FieldImageBytes(noDisk);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const authorizedUrl = 'https://cdn.example/stallrun-demand-images/huge.png?sig=ok';

  const first = cache.read(scope, 'huge', 5_000, async () => {
    await gate;
    throw new DirectImageFallback(authorizedUrl, 'oversized');
  });
  const second = cache.read(scope, 'huge', 5_000, async () => {
    throw new Error('second download callback must not run');
  });

  release();
  const [r1, r2] = await Promise.allSettled([first, second]);
  assert.equal(r1.status, 'rejected');
  assert.equal(r2.status, 'rejected');
  assert.ok(r1.reason instanceof DirectImageFallback);
  assert.ok(r2.reason instanceof DirectImageFallback);
  assert.equal(r1.reason.url, authorizedUrl);
  assert.equal(r2.reason.url, authorizedUrl);
});
